/**
 * OpenAI CV Scoring Service
 * Uses GPT-4 to score a resume against a job description.
 * Returns the same structure as scorer.js for consistency.
 */

const TIMEOUT_MS = Number(process.env.OPENAI_TIMEOUT_MS || 120000);
const MAX_COMPLETION_TOKENS = Number(process.env.OPENAI_MAX_COMPLETION_TOKENS || 2600);

function invalidResponse(reason, message) {
  return Object.assign(new Error(message), { code: 'OPENAI_INVALID_RESPONSE', reason });
}

function parseScoringResponse(response) {
  const choice = response?.choices?.[0];
  const content = choice?.message?.content;
  if (choice?.message?.refusal || choice?.finish_reason === 'content_filter') {
    throw invalidResponse('refused', 'OpenAI declined to generate this assessment.');
  }
  if (choice?.finish_reason === 'length') {
    throw invalidResponse('truncated', 'OpenAI reached the output token limit before completing the assessment.');
  }
  if (typeof content !== 'string' || !content.trim()) {
    throw invalidResponse('empty', 'OpenAI returned an empty scoring response.');
  }
  let parsed;
  try {
    parsed = JSON.parse(content);
  } catch (err) {
    throw invalidResponse('invalid_json', 'OpenAI returned malformed JSON instead of a complete assessment.');
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw invalidResponse('invalid_json', 'OpenAI returned an invalid assessment object.');
  }
  return parsed;
}

function normaliseQuantitativeAnalysis(analysis) {
  const toScore = (value, label) => {
    if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim())) {
      throw invalidResponse('invalid_scores', `OpenAI returned a missing or invalid ${label} score.`);
    }
    const score = Number(value);
    if (!Number.isFinite(score) || score < 0 || score > 100) {
      throw invalidResponse('invalid_scores', `OpenAI returned an invalid ${label} score.`);
    }
    return Math.round(score);
  };

  return {
    requirements: toScore(analysis?.requirements, 'requirements'),
    roleFit: toScore(analysis?.roleFit, 'role fit'),
    experience: toScore(analysis?.experience, 'experience'),
  };
}

async function scoreWithOpenAI(resumeText, jobDescription, targetRole = null, jobTitle = '') {
  if (resumeText.length > 50000) throw new Error('Resume text is too long for AI screening (maximum 50,000 characters). Please shorten it and retry.');
  if (jobDescription.length > 30000) throw new Error('Job description is too long for AI screening (maximum 30,000 characters). Please shorten it and retry.');
  const { OpenAI } = require('openai');
  const client = new OpenAI({
    apiKey: process.env.OPENAI_API_KEY,
    timeout: TIMEOUT_MS,
    maxRetries: 2,
  });

  const systemPrompt = `You are an expert recruitment consultant.
Analyse the provided CV and job description, then return a structured JSON scoring response.`;

  const userPrompt = `
You are an expert recruitment consultant analyzing how well a resume matches a job description.

**IMPORTANT: Assess only job-related evidence from the CV. Do not infer protected characteristics or use them in the assessment.**

Target job title: ${jobTitle || 'Not specified'}

Job Description:
${jobDescription}

Resume:
${resumeText}

Inferred role hint: ${targetRole || 'Not specified'} (may be inaccurate; the job description takes precedence)

Analyze the resume against the job description and return ONLY valid JSON (no markdown, no commentary):

{
  "score": 0.0-1.0,
  "score_pct": 0-100,
  "rating": 1-5,
  "label": "Excellent match|Strong match|Good match|Moderate match|Weak match",
  "recommendation": "one sentence recommendation",
  "summary": "6-8 sentence recruiter-ready candidate overview",
  "strengths": ["strength 1", "strength 2", ...],
  "gaps": ["gap 1", "gap 2", ...],
  "assessment": {
    "requirements": [{"requirement": "string", "fit": "strong|partial|not_met", "evidence": "CV-grounded evidence"}],
    "reasons": [{"claim": "string", "evidence": "CV-grounded evidence"}],
    "useCases": [{"capability": "string", "useCase": "string"}],
    "interviewQuestions": [{"question": "string", "gap": "string"}]
  },
  "quantitativeAnalysis": {
    "requirements": 0-100,
    "roleFit": 0-100,
    "experience": 0-100
  }
}

**Quantitative scoring criteria:**
- quantitativeAnalysis.requirements: match the CV's demonstrated hard skills, tools, qualifications, and responsibilities against the JD's required requirements. Do not award points for unproven claims.
- quantitativeAnalysis.roleFit: match the candidate's actual roles, scope, seniority, and domain against the target role. Do not use location or protected characteristics.
- quantitativeAnalysis.experience: compare only relevant experience evidenced in the CV against the JD's stated experience expectations. If the JD gives no experience expectation, score the demonstrated relevance and depth.
- Return an integer from 0 to 100 for every quantitativeAnalysis field. These fields are required and must not be null.
- The application calculates an informational weighted score as Requirements 60%, Role fit 20%, Experience 20%. Its recommendation is based on the number of assessment requirements marked strong: 3 or more Strong Hire, 1 or 2 Consider, 0 Reject. If no requirements are available, review is needed.
- Provide equally detailed, specific analysis for Strong Hire, Consider, and Reject; a high score is not a substitute for an explanation.
- In summary, explain the candidate's fit for this particular job, connect their most relevant CV-supported experience and skills to the job's responsibilities, and identify the most important uncertainties or requirements to clarify. Use 6-8 substantive sentences rather than a list of keywords. Cover: (1) overall fit for the specific role, (2) the strongest CV-supported evidence with the technologies or scope actually demonstrated, (3) how that experience maps to the job's key responsibilities, (4) any seniority, domain or environment match, and (5) the most important uncertainties or requirements to clarify. Never return fewer than 5 sentences. Write plain prose without headings, scores, recommendation labels, bullet points, or protected-characteristic inferences.
- For each important job requirement, assessment.requirements should explain the fit and cite specific CV evidence; where evidence is missing, say it is not shown in the CV, not that the candidate lacks the skill.
- assessment.reasons should explain why specific CV evidence matters for this role. assessment.useCases should describe realistic role-relevant applications of demonstrated capabilities without claiming the candidate has performed them. assessment.interviewQuestions should help verify important uncertainties or the depth of demonstrated experience, including for strong candidates.
- strengths and gaps must be specific descriptive phrases, not isolated keywords. Include only supported strengths and meaningful uncertainties; do not invent gaps to fill a quota.
- All evidence must be explicitly supported by the CV. Do not invent experience, achievements, employers, qualifications, or facts about the candidate. Use empty arrays when appropriate and keep the assessment focused on the job description.
`.trim();

  if (!Number.isInteger(MAX_COMPLETION_TOKENS) || MAX_COMPLETION_TOKENS < 1 || MAX_COMPLETION_TOKENS > 16000) {
    throw new Error('OPENAI_MAX_COMPLETION_TOKENS must be an integer between 1 and 16000.');
  }
  let request = {
    model: process.env.OPENAI_MODEL || 'gpt-6-luna',
    messages: [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userPrompt },
    ],
    max_completion_tokens: MAX_COMPLETION_TOKENS,
    response_format: { type: 'json_object' },
  };
  let result;
  let quantitativeAnalysis;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      let response;
      try {
        response = await client.chat.completions.create(request, { signal: controller.signal });
        result = parseScoringResponse(response);
        quantitativeAnalysis = normaliseQuantitativeAnalysis(result.quantitativeAnalysis);
        break;
      } catch (error) {
        if (controller.signal.aborted) throw new Error('OpenAI screening timed out. Please retry with fewer files.');
        const willRetry = attempt === 0 && error.code === 'OPENAI_INVALID_RESPONSE' && error.reason !== 'refused';
        if (error.code === 'OPENAI_INVALID_RESPONSE') {
          const choice = response?.choices?.[0];
          const tokenCount = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
          console.warn('[openai screening] invalid response', JSON.stringify({
            attempt: attempt + 1,
            reason: error.reason,
            willRetry,
            finishReason: ['stop', 'length', 'content_filter', 'tool_calls', 'function_call'].includes(choice?.finish_reason) ? choice.finish_reason : 'unknown',
            contentCharacters: typeof choice?.message?.content === 'string' ? choice.message.content.length : 0,
            maxCompletionTokens: request.max_completion_tokens,
            promptTokens: tokenCount(response?.usage?.prompt_tokens),
            completionTokens: tokenCount(response?.usage?.completion_tokens),
            reasoningTokens: tokenCount(response?.usage?.completion_tokens_details?.reasoning_tokens),
          }));
        }
        if (!willRetry) throw error;
        request = {
          ...request,
          max_completion_tokens: error.reason === 'truncated' ? Math.min(MAX_COMPLETION_TOKENS * 2, 16000) : MAX_COMPLETION_TOKENS,
          messages: [
            { role: 'system', content: `${systemPrompt}\nThe previous attempt did not produce a valid complete assessment. Return a fresh, concise JSON object with all required fields, including quantitativeAnalysis.requirements, roleFit and experience as numbers from 0 to 100. Do not omit important job requirements or invent evidence to fill fields.` },
            { role: 'user', content: userPrompt },
          ],
        };
      }
    }
  } finally {
    clearTimeout(timeout);
  }

  // Normalise to ensure all required fields exist.
  return {
    score: result.score || 0,
    score_pct: result.score_pct || Math.round((result.score || 0) * 100),
    rating: result.rating || 1,
    label: result.label || 'Unknown',
    recommendation: result.recommendation || '',
    summary: String(result.summary || '').trim(),
    strengths: result.strengths || [],
    gaps: result.gaps || [],
    assessment: normaliseAssessment(result.assessment),
    details: {
      ...(result.details || {}),
      skills: quantitativeAnalysis.requirements / 100,
      title: quantitativeAnalysis.roleFit / 100,
      experience: quantitativeAnalysis.experience / 100,
      quantitativeAnalysis,
    },
  };
}

function normaliseAssessment(assessment) {
  const safeArray = value => Array.isArray(value) ? value.filter(item => item && typeof item === 'object') : [];
  return {
    requirements: safeArray(assessment?.requirements).map(item => ({
      requirement: String(item.requirement || '').trim(),
      fit: ['strong', 'partial', 'not_met'].includes(item.fit) ? item.fit : null,
      evidence: String(item.evidence || '').trim(),
      evidenceSource: 'model_assessment',
    })).filter(item => item.requirement),
    reasons: safeArray(assessment?.reasons).map(item => ({
      claim: String(item.claim || '').trim(), evidence: String(item.evidence || '').trim(), evidenceSource: 'model_assessment',
    })).filter(item => item.claim),
    useCases: safeArray(assessment?.useCases).map(item => ({
      capability: String(item.capability || '').trim(), useCase: String(item.useCase || '').trim(),
    })).filter(item => item.capability),
    interviewQuestions: safeArray(assessment?.interviewQuestions).map(item => ({
      question: String(item.question || '').trim(), gap: String(item.gap || '').trim(),
    })).filter(item => item.question),
  };
}

module.exports = { scoreWithOpenAI, parseScoringResponse, normaliseQuantitativeAnalysis };
