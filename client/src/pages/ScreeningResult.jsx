import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import api from '../utils/api';
import { getSummaryDetails } from '../utils/screeningEvidence';

const RECOMMENDATION_STYLE = {
  'Strong Hire': 'bg-emerald-100 text-emerald-800 border-emerald-200',
  Consider: 'bg-amber-100 text-amber-800 border-amber-200',
  Reject: 'bg-rose-100 text-rose-800 border-rose-200',
};

const FIT_STYLE = {
  strong: 'bg-emerald-100 text-emerald-800',
  partial: 'bg-amber-100 text-amber-800',
  not_met: 'bg-rose-100 text-rose-800',
};

const EVIDENCE_SOURCE_LABEL = {
  cv_excerpt: 'CV excerpt',
  model_assessment: 'AI assessment',
  generated_fallback: 'Generated guidance',
  unavailable: 'Evidence unavailable',
};

export default function ScreeningResult() {
  const { screeningId } = useParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [screening, setScreening] = useState(null);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);
  const [pipelineLoading, setPipelineLoading] = useState(false);
  const [candidateChoices, setCandidateChoices] = useState(null);
  const prompted = useRef(false);

  useEffect(() => {
    let active = true;
    api.get(`/screen/screening/${screeningId}`)
      .then(response => { if (active) setScreening(response.data.screening); })
      .catch(requestError => { if (active) setError(requestError.response?.data?.error || 'Could not load this assessment.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [screeningId]);

  const addToPipeline = useCallback(async (choice = {}) => {
    setPipelineLoading(true);
    setError('');
    try {
      const response = await api.patch(`/screen/screening/${screeningId}/decision`, { decision: 'shortlisted', ...choice });
      setScreening(response.data.screening);
      setCandidateChoices(null);
      if (response.data.createdCandidate && location.state?.resumeFile) {
        try {
          const form = new FormData();
          form.append('cv', location.state.resumeFile);
          await api.put(`/candidates/${response.data.candidateId}`, form);
        } catch (_) {
          setError('The candidate was added, but the resume could not be attached. Upload it from the candidate profile.');
        }
      }
    } catch (requestError) {
      if (requestError.response?.data?.code === 'CANDIDATE_CONFIRMATION_REQUIRED') {
        setCandidateChoices(requestError.response.data.candidates);
      } else {
        setError(requestError.response?.data?.error || 'Could not add this candidate to the pipeline.');
      }
    } finally {
      setPipelineLoading(false);
    }
  }, [screeningId, location.state]);

  useEffect(() => {
    if (screening && location.state?.addToPipeline && !prompted.current) {
      prompted.current = true;
      addToPipeline();
    }
  }, [screening, location.state, addToPipeline]);

  if (loading) return <div className="p-10 flex justify-center"><div className="animate-spin rounded-full h-8 w-8 border-4 border-blue-600 border-t-transparent" /></div>;
  if (error && !screening) return <div className="card p-5 text-red-700 bg-red-50 border-red-200">{error}</div>;

  const assessment = screening.assessment || {};
  const decisionLabels = { shortlisted: 'Shortlisted', hold: 'On hold', rejected: 'Rejected' };
  const requirements = assessment.requirements || [];
  const reasons = assessment.reasons || [];
  const useCases = assessment.useCases || [];
  const interviewQuestions = assessment.interviewQuestions || [];
  const jobRequirements = requirements.slice(0, 3).map(item => item.requirement).filter(Boolean);
  const summary = screening.summary?.replace(
    /^(?:Quantitative screening\s*-\s*)?(?:Strong Hire|Consider|Reject)\s*\(\s*\d+\s*\/\s*100\s*\)\.\s*(?:Key skill gaps:\s*)?/i,
    '',
  ).trim();
  const summaryDetails = getSummaryDetails(screening, summary);

  return (
    <div className="max-w-7xl mx-auto space-y-5 pb-10">
      {error && <div className="p-3 text-sm text-red-700 bg-red-50 border border-red-200 rounded-lg">{error}</div>}
      {candidateChoices && (
        <section role="dialog" aria-labelledby="candidate-choice-title" className="card p-5 space-y-3">
          <h2 id="candidate-choice-title" className="font-semibold text-slate-900">Choose a candidate profile</h2>
          <p className="text-sm text-slate-600">Select the matching person or create a separate profile.</p>
          <div className="space-y-2">
            {candidateChoices.map(candidate => (
              <button key={candidate.id} type="button" disabled={pipelineLoading} onClick={() => addToPipeline({ candidateId: candidate.id })} className="w-full text-left border border-slate-200 rounded p-3 hover:bg-slate-50 disabled:opacity-60">
                <span className="font-medium text-slate-900">{candidate.name}</span>
                <span className="block text-sm text-slate-600">{[candidate.email, candidate.current_title].filter(Boolean).join(' · ') || 'No contact or role available'}</span>
              </button>
            ))}
          </div>
          <div className="flex gap-2 flex-wrap">
            <button type="button" className="btn-primary text-sm" disabled={pipelineLoading} onClick={() => addToPipeline({ createNew: true })}>Create new profile</button>
            <button type="button" className="btn-secondary text-sm" disabled={pipelineLoading} onClick={() => setCandidateChoices(null)}>Cancel</button>
          </div>
        </section>
      )}
      {screening.unreliableEvidence && <div role="alert" className="p-3 text-sm text-amber-900 bg-amber-50 border border-amber-300 rounded-lg">Some extracted CV text was unreadable. This assessment may be unreliable; upload a readable CV and screen it again.</div>}
      {screening.openaiFallback && <div role="alert" className="p-3 text-sm text-amber-900 bg-amber-50 border border-amber-300 rounded-lg">OpenAI returned an invalid response, so this result used local screening. Retry OpenAI screening for an AI assessment.</div>}

      <section className="card overflow-hidden">
        <div className="p-5 md:p-6">
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <button onClick={() => navigate(-1)} className="text-sm text-slate-500 hover:text-slate-800">Back to screenings</button>
            <div className="flex items-center gap-2">
              <span className={`px-3 py-1.5 rounded-full border text-sm font-semibold ${RECOMMENDATION_STYLE[screening.recommendation] || 'bg-slate-100 text-slate-700 border-slate-200'}`}>{screening.recommendation || 'Review needed'}</span>
              {screening.reviewDecision && <span className="px-3 py-1.5 rounded-full bg-slate-100 text-slate-700 text-sm font-medium">{decisionLabels[screening.reviewDecision]}</span>}
              {(screening.reviewDecision !== 'shortlisted' || !screening.candidateId) && <button disabled={pipelineLoading} onClick={() => addToPipeline()} className="btn-primary text-sm disabled:opacity-60">{pipelineLoading ? 'Adding...' : 'Add to Pipeline'}</button>}
            </div>
          </div>

          <div className="mt-5">
            <p className="text-xs uppercase tracking-wide text-slate-400">Candidate overview</p>
            <h1 className="text-2xl font-bold text-slate-900 mt-1">{screening.name || 'Name unavailable'}</h1>
            {screening.yearsExperience ? <p className="text-sm text-slate-500 mt-1">{screening.yearsExperience} years experience</p> : null}
          </div>

          <div className="mt-5 grid gap-4 lg:grid-cols-[minmax(0,1.35fr)_minmax(18rem,.65fr)]">
            <section className="rounded-lg border border-slate-100 p-5">
              <h2 className="font-semibold text-slate-900">Candidate Summary</h2>
              <p className="mt-3 whitespace-pre-line text-sm leading-relaxed text-slate-700">{summary || 'This candidate has been assessed against the requirements for the role. Review the detailed analysis before making a decision.'}</p>
              {summaryDetails.map((detail, index) => <p key={index} className="mt-3 text-sm leading-relaxed text-slate-700">{detail}</p>)}

              <div className="mt-5 border-t border-slate-100 pt-4">
                <p className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">Role considered</p>
                <p className="text-sm font-semibold text-slate-800 mt-2">{screening.jobTitle || 'Role not specified'}</p>
                {jobRequirements.length > 0 && <ul className="mt-2 flex flex-wrap gap-2">{jobRequirements.map(requirement => <li key={requirement} className="rounded bg-slate-100 px-2 py-1 text-xs text-slate-600">{requirement}</li>)}</ul>}
              </div>
            </section>

            <aside className="rounded-lg border border-slate-100 bg-slate-50/70 p-5">
              <h2 className="font-semibold text-slate-900">Assessment Overview</h2>
              <p className="mt-3 text-sm text-slate-600">Screening mode: {screening.screeningProvider === 'openai' ? 'OpenAI' : screening.screeningProvider === 'local' ? 'Local' : 'Unknown'}</p>
              <span className={`mt-4 inline-flex px-3 py-1.5 rounded-full border text-sm font-semibold ${RECOMMENDATION_STYLE[screening.recommendation] || 'bg-slate-100 text-slate-700 border-slate-200'}`}>{screening.recommendation || 'Review needed'}</span>
              <p className="mt-3 text-sm leading-relaxed text-slate-600">{screening.recommendation === 'Review needed' ? 'A reliable requirement assessment is unavailable. Screen a readable CV again before making a decision.' : "Review the candidate's CV evidence and clarify key requirements before making a decision."}</p>
            </aside>
          </div>
        </div>
      </section>

      <div id="assessment-details" className="grid lg:grid-cols-[1.05fr_.95fr] gap-5 items-start">
        <div className="space-y-5">
          <section className="card p-5">
            <div className="flex items-center justify-between gap-3">
              <h2 className="font-semibold text-slate-900">Key reasons behind our assessment</h2>
              <span className="text-[11px] font-semibold text-slate-400">{reasons.length} reasons</span>
            </div>
            {reasons.length ? <div className="mt-4 space-y-3">{reasons.map((item, index) => <div key={`${item.claim}-${index}`} className="border border-slate-100 bg-slate-50/70 rounded-lg p-3">
              <div className="flex gap-3"><span className="shrink-0 w-5 h-5 rounded bg-indigo-50 text-indigo-700 text-xs font-semibold flex items-center justify-center">{index + 1}</span><div><p className="text-sm font-semibold text-slate-800">{item.claim}</p><p className="text-sm text-slate-600 leading-relaxed mt-1">{item.evidence}</p><p className="text-[11px] font-medium text-slate-400 mt-2">{EVIDENCE_SOURCE_LABEL[item.evidenceSource] || 'Assessment guidance'}</p></div></div>
            </div>)}</div> : <p className="mt-3 text-sm text-slate-500">No evidence summary was captured for this screening.</p>}
          </section>

          <section className="card overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100"><h2 className="font-semibold text-slate-900">Requirement by requirement</h2></div>
            {requirements.length ? <div className="divide-y divide-slate-100">{requirements.map((item, index) => <div key={`${item.requirement}-${index}`} className="px-5 py-3 grid grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)_auto] gap-3 items-start">
              <p className="text-sm font-medium text-slate-800">{item.requirement}</p><div><p className="text-sm text-slate-600">{item.evidence}</p><p className="text-[11px] font-medium text-slate-400 mt-1">{EVIDENCE_SOURCE_LABEL[item.evidenceSource] || 'Assessment guidance'}</p></div><span className={`shrink-0 text-[11px] px-2 py-1 rounded font-semibold ${FIT_STYLE[item.fit] || 'bg-slate-100 text-slate-700'}`}>{FIT_STYLE[item.fit] ? item.fit.replace('_', ' ') : 'Not assessed'}</span>
            </div>)}</div> : <p className="p-5 text-sm text-slate-500">No requirement-level evidence was captured for this screening.</p>}
          </section>
        </div>

        <div className="space-y-5">
          <section className="card p-5">
            <h2 className="font-semibold text-slate-900">Potential value to company</h2>
            {useCases.length ? <div className="mt-4 space-y-3">{useCases.map((item, index) => <div key={`${item.capability}-${index}`} className="border border-slate-100 rounded-lg p-3">
              <p className="text-sm font-semibold text-slate-800">{item.capability}</p><p className="text-sm text-slate-600 leading-relaxed mt-1">{item.useCase}</p>
            </div>)}</div> : <p className="mt-3 text-sm text-slate-500">No role-specific use cases were captured.</p>}
          </section>

          <section className="card p-5">
            <h2 className="font-semibold text-slate-900">Ask at interview</h2>
            {interviewQuestions.length ? <ol className="mt-4 space-y-3">{interviewQuestions.map((item, index) => <li key={`${item.question}-${index}`} className="grid grid-cols-[1.25rem_1fr] gap-2">
              <span className="text-sm font-semibold text-slate-400">{index + 1}</span><div><p className="text-sm font-medium text-slate-800">{item.question}</p><p className="mt-1 text-sm text-slate-500">{item.gap}</p></div>
            </li>)}</ol> : <p className="mt-3 text-sm text-slate-500">No specific gaps were identified for follow-up.</p>}
          </section>
        </div>
      </div>

      <aside className="border-t border-slate-200 pt-5 text-xs text-slate-500 leading-relaxed">{screening.screeningProvider === 'openai' ? 'AI-assisted assessment' : screening.screeningProvider === 'local' ? 'Keyword-based assessment' : 'Screening assessment'} based on the CV and requirements supplied for this role. It supports recruiter review and must not determine a hiring outcome on its own.</aside>
      <Link to="/cv-match" className="text-sm text-blue-700 hover:text-blue-900 font-medium">Screen another candidate</Link>
    </div>
  );
}