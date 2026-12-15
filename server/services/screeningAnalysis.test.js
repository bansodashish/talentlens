const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { composeHRSummary } = require('./screeningSummary');
const { scoreWithOpenAI, parseScoringResponse, normaliseQuantitativeAnalysis } = require('./openaiScorer');

test('classifies incomplete and refused AI responses before parsing JSON', () => {
  for (const content of ['', '{}', '{"summary":']) {
    assert.throws(() => parseScoringResponse({ choices: [{ finish_reason: 'length', message: { content } }] }),
      error => error.code === 'OPENAI_INVALID_RESPONSE' && error.reason === 'truncated');
  }
  assert.throws(() => parseScoringResponse({ choices: [{ message: { refusal: 'Private refusal text', content: '' } }] }),
    error => error.reason === 'refused' && !error.message.includes('Private'));
  for (const content of ['null', '[]', '"text"', '{broken']) {
    assert.throws(() => parseScoringResponse({ choices: [{ message: { content } }] }),
      error => error.code === 'OPENAI_INVALID_RESPONSE');
  }
  assert.deepEqual(parseScoringResponse({ choices: [{ message: { content: '{"summary":"Valid JSON"}' } }] }), { summary: 'Valid JSON' });
});

test('does not coerce booleans or arrays into AI assessment scores', () => {
  for (const requirements of [false, [], ' ', null, undefined, 101]) {
    assert.throws(() => normaliseQuantitativeAnalysis({ requirements, roleFit: 80, experience: 70 }),
      error => error.code === 'OPENAI_INVALID_RESPONSE' && error.reason === 'invalid_scores');
  }
});

test('retries invalid AI output once without carrying partial candidate assessments forward', async () => {
  const valid = { summary: 'Payroll evidence is present.', strengths: [], gaps: [], assessment: {}, quantitativeAnalysis: { requirements: 80, roleFit: 75, experience: 70 } };
  const complete = { choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(valid) } }] };
  const truncated = { choices: [{ finish_reason: 'length', message: { content: '{"summary":"PRIVATE PARTIAL OUTPUT' } }] };
  let responses;
  let requests;
  const originalLoad = Module._load;
  class FakeOpenAI {
    constructor() {
      this.chat = { completions: { create: async options => {
        requests.push(options);
        const response = responses.shift();
        if (response instanceof Error) throw response;
        return response;
      } } };
    }
  }
  Module._load = function (name, ...args) {
    return name === 'openai' ? { OpenAI: FakeOpenAI } : originalLoad.call(this, name, ...args);
  };
  try {
    for (const first of [truncated, { choices: [{ message: { content: '{}' } }] }, { choices: [{ message: { content: '{bad' } }] }]) {
      responses = [first, complete];
      requests = [];
      const result = await scoreWithOpenAI('Payroll experience', 'Payroll role');
      assert.equal(result.details.skills, 0.8);
      assert.equal(requests.length, 2);
      assert.doesNotMatch(JSON.stringify(requests[1]), /PRIVATE PARTIAL OUTPUT/);
      if (first === truncated) assert.ok(requests[1].max_completion_tokens > requests[0].max_completion_tokens);
    }
    responses = [truncated, truncated, complete];
    requests = [];
    await assert.rejects(() => scoreWithOpenAI('Payroll experience', 'Payroll role'), error => error.reason === 'truncated');
    assert.equal(requests.length, 2);
    responses = [{ choices: [{ finish_reason: 'content_filter', message: { content: '' } }] }, complete];
    requests = [];
    await assert.rejects(() => scoreWithOpenAI('Payroll experience', 'Payroll role'), error => error.reason === 'refused');
    assert.equal(requests.length, 1);
    responses = [Object.assign(new Error('Authentication failed'), { status: 401 }), complete];
    requests = [];
    await assert.rejects(() => scoreWithOpenAI('Payroll experience', 'Payroll role'), /Authentication failed/);
    assert.equal(requests.length, 1);
  } finally {
    Module._load = originalLoad;
  }
});

test('logs safe diagnostics for empty AI responses on both attempts', async () => {
  const originalLoad = Module._load;
  const originalWarn = console.warn;
  const logs = [];
  let finishReason = 'length';
  class FakeOpenAI {
    constructor() {
      this.chat = { completions: { create: async () => ({
        choices: [{ finish_reason: finishReason, message: { content: '', privateField: 'PRIVATE RESPONSE' } }],
        usage: { prompt_tokens: 900, completion_tokens: 2600, completion_tokens_details: { reasoning_tokens: 2600 }, privateField: 'PRIVATE USAGE' },
      }) } };
    }
  }
  Module._load = function (name, ...args) {
    return name === 'openai' ? { OpenAI: FakeOpenAI } : originalLoad.call(this, name, ...args);
  };
  console.warn = (...args) => logs.push(args);
  try {
    for (const reason of ['length', 'stop']) {
      finishReason = reason;
      logs.length = 0;
      await assert.rejects(() => scoreWithOpenAI('PRIVATE CV', 'PRIVATE JD'),
        error => error.reason === (reason === 'length' ? 'truncated' : 'empty'));
      assert.equal(logs.length, 2);
      for (const [index, [prefix, serialized]] of logs.entries()) {
        assert.equal(prefix, '[openai screening] invalid response');
        const diagnostic = JSON.parse(serialized);
        assert.equal(diagnostic.attempt, index + 1);
        assert.equal(diagnostic.willRetry, index === 0);
        assert.equal(diagnostic.finishReason, reason);
        assert.equal(diagnostic.reason, reason === 'length' ? 'truncated' : 'empty');
        assert.equal(diagnostic.contentCharacters, 0);
        assert.equal(diagnostic.promptTokens, 900);
        assert.equal(diagnostic.completionTokens, 2600);
        assert.equal(diagnostic.reasoningTokens, 2600);
        assert.ok(diagnostic.maxCompletionTokens > 0);
      }
      assert.doesNotMatch(JSON.stringify(logs), /PRIVATE/);
    }
  } finally {
    Module._load = originalLoad;
    console.warn = originalWarn;
  }
});

test('preserves detailed saved assessment prose without adding keyword lists', () => {
  const summary = 'The candidate built Kubernetes platforms. Demonstrated strengths include leading a production migration. Areas to clarify include the scale of their responsibilities.';
  assert.equal(composeHRSummary({ summary, strengths: ['kubernetes'], gaps: ['gitlab'] }), summary);
  assert.equal(composeHRSummary({ summary: `Quantitative screening - Consider (75/100). ${summary}` }), summary);
});

test('constructs a cautious summary when no narrative was saved', () => {
  const summary = composeHRSummary({ jobTitle: 'DevOps Engineer', strengths: ['Matched: Kubernetes'], gaps: ['Missing: GitLab'] });
  assert.match(summary, /DevOps Engineer/);
  assert.match(summary, /Kubernetes/);
  assert.match(summary, /Areas to clarify include GitLab/);
  assert.equal(composeHRSummary({ summary }), summary);
});

test('grounds the fallback summary in a real CV excerpt when one is available', () => {
  const assessment = {
    reasons: [{ claim: 'Demonstrates Kubernetes', evidence: 'Platform engineer with 14 years of Kubernetes experience.', evidenceSource: 'cv_excerpt' }],
    requirements: [],
  };
  const summary = composeHRSummary({ jobTitle: 'DevOps Engineer', strengths: ['Kubernetes'], gaps: [], assessment });
  assert.match(summary, /CV includes the following evidence/i);
  assert.match(summary, /Platform engineer with 14 years of Kubernetes experience\./);
});

test('rebuilds a saved generic summary using deduplicated CV evidence', () => {
  const evidence = { requirement: 'Kubernetes', evidence: 'Built Kubernetes platforms.', evidenceSource: 'cv_excerpt' };
  const assessment = { requirements: [evidence], reasons: [evidence, { evidence: 'Implemented Prometheus monitoring.', evidenceSource: 'cv_excerpt' }] };
  const summary = composeHRSummary({
    summary: 'The CV shows evidence relevant. Demonstrated strengths include kubernetes, prometheus, end-to-end. Further discussion should confirm the depth of experience against the role requirements.',
    strengths: ['kubernetes', 'prometheus'], assessment,
  });
  assert.match(summary, /Built Kubernetes platforms/);
  assert.match(summary, /Implemented Prometheus monitoring/);
  assert.equal((summary.match(/Built Kubernetes platforms/g) || []).length, 1);
  assert.doesNotMatch(summary, /The CV shows evidence relevant/);
  assert.doesNotMatch(summary, /screening matched the following terms/);
});

test('rebuilds the prior quoted fallback without treating it as AI prose', () => {
  const summary = 'The CV shows evidence relevant for the Engineer role. Demonstrated strengths include Kubernetes. This is grounded in CV evidence such as: "Old excerpt.". Further discussion should confirm the depth of experience against the role requirements.';
  const result = composeHRSummary({ summary, assessment: { reasons: [{ evidence: 'New saved excerpt.', evidenceSource: 'cv_excerpt' }] } });
  assert.match(result, /New saved excerpt/);
  assert.doesNotMatch(result, /Old excerpt/);
});

test('builds a fuller grounded paragraph from saved reasons and use cases', () => {
  const assessment = {
    reasons: [{ claim: 'Demonstrates Kubernetes in production', evidence: 'Built Kubernetes platforms.', evidenceSource: 'cv_excerpt' }],
    useCases: [{ capability: 'Kubernetes', useCase: 'Apply Kubernetes to deploy and scale platform services in the role.' }],
    requirements: [{ requirement: 'GitLab CI', fit: 'not_met', evidence: 'No evidence', evidenceSource: 'generated_fallback' }],
  };
  const summary = composeHRSummary({ strengths: ['Kubernetes'], gaps: ['GitLab CI'], assessment, jobTitle: 'DevOps Engineer' });
  assert.match(summary, /Built Kubernetes platforms/);
  assert.match(summary, /Demonstrates Kubernetes in production/);
  assert.match(summary, /could be expected to contribute to work such as/);
  assert.match(summary, /projection of fit, not a claim/);
  assert.match(summary, /Areas to clarify include GitLab CI/);
});

test('never quotes a CV excerpt containing contact details', () => {
  const assessment = {
    reasons: [
      { claim: 'Demonstrates Email', evidence: 'Contact me at jane@example.com for references.', evidenceSource: 'cv_excerpt' },
      { claim: 'Demonstrates Kubernetes', evidence: 'Built Kubernetes platforms for 5 years.', evidenceSource: 'cv_excerpt' },
    ],
    requirements: [],
  };
  const summary = composeHRSummary({ jobTitle: 'DevOps Engineer', strengths: ['Kubernetes'], gaps: [], assessment });
  assert.doesNotMatch(summary, /jane@example\.com/);
  assert.match(summary, /Built Kubernetes platforms for 5 years\./);
});

test('OpenAI receives instructions for detailed grounded reports at every recommendation level', async () => {
  let request;
  const originalLoad = Module._load;
  class FakeOpenAI {
    constructor() {
      this.chat = { completions: { create: async options => {
        request = options;
        return { choices: [{ message: { content: JSON.stringify({
          summary: 'The CV describes production Kubernetes work.',
          strengths: ['Production Kubernetes'], gaps: [],
          assessment: { reasons: [{ claim: 'Kubernetes', evidence: 'Production Kubernetes work' }] },
          quantitativeAnalysis: { requirements: 90, roleFit: 85, experience: 80 },
        }) } }] };
      } } };
    }
  }
  Module._load = function (name, ...args) {
    return name === 'openai' ? { OpenAI: FakeOpenAI } : originalLoad.call(this, name, ...args);
  };
  try {
    const result = await scoreWithOpenAI('Production Kubernetes work in platform engineering.', 'DevOps Engineer using Kubernetes.', 'demand_planner');
    const prompt = request.messages[1].content;
    assert.match(prompt, /equally detailed, specific analysis for Strong Hire, Consider, and Reject/i);
    assert.match(prompt, /not that the candidate lacks the skill/i);
    assert.match(prompt, /job description takes precedence/i);
    assert.match(prompt, /3 or more Strong Hire, 1 or 2 Consider, 0 Reject/i);
    assert.match(prompt, /6-8 substantive sentences/);
    assert.match(prompt, /Never return fewer than 5 sentences/);
    assert.deepEqual(result.details.quantitativeAnalysis, { requirements: 90, roleFit: 85, experience: 80 });
    assert.equal(result.assessment.reasons[0].evidenceSource, 'model_assessment');

    const longResume = `${'Resume content. '.repeat(350)}Experience with PAYE and payroll reconciliation.`;
    const longJob = `${'Job details. '.repeat(250)}Auto-enrolment and KeyPay required.`;
    await scoreWithOpenAI(longResume, longJob);
    assert.ok(request.messages[1].content.includes(longResume));
    assert.ok(request.messages[1].content.includes(longJob));
    await assert.rejects(() => scoreWithOpenAI('x'.repeat(50001), 'Payroll'), /resume.*too long/i);
    await assert.rejects(() => scoreWithOpenAI('Payroll experience', 'x'.repeat(30001)), /job description.*too long/i);
  } finally {
    Module._load = originalLoad;
  }
});