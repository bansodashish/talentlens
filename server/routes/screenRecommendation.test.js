const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const { RECOMMENDATION_POLICY } = require('../services/screeningRecommendation');

test('batch, detail and history use the same policy for new and legacy screenings', () => {
  const corrupt = '> bjbj o {k {k $ ! ! 5 5 5 5 5 8 16 6 L 5 Yg | 8 : C8 C8 ; ; ; f f f f excel > > > ; 5 C8 f > ; f > > b d C8 e';
  const rows = [
    { id: 1, batch_id: 'batch', candidate_name: 'New candidate', job_title: 'Engineer', key_skills: '[]', raw_json: JSON.stringify({ recommendationPolicy: RECOMMENDATION_POLICY, assessment: { requirements: [{ requirement: 'Skill', fit: 'strong' }], reasons: [], useCases: [], interviewQuestions: [] } }), recommendation: 'Consider', must_have_score: 0, title_match_score: 0, experience_score: 0, status: 'completed', created_at: '2026-01-02' },
    { id: 2, batch_id: 'batch', candidate_name: 'Previous candidate', job_title: 'Engineer', key_skills: '[]', raw_json: JSON.stringify({ assessment: { requirements: [{ requirement: 'Excel', fit: 'strong', evidence: corrupt, evidenceSource: 'cv_excerpt' }], reasons: [{ claim: 'Excel', evidence: corrupt, evidenceSource: 'cv_excerpt' }], useCases: [], interviewQuestions: [] } }), resume_text: corrupt, summary: corrupt, recommendation: 'Strong Hire', must_have_score: 0, title_match_score: 0, experience_score: 0, status: 'completed', created_at: '2026-01-01' },
    { id: 3, batch_id: 'batch', candidate_name: 'Historical candidate', job_title: 'Engineer', key_skills: '[]', raw_json: JSON.stringify({ assessment: { requirements: [{ requirement: 'Kubernetes', fit: 'strong' }, { requirement: 'Python', fit: 'strong' }, { requirement: 'SQL', fit: 'strong' }], reasons: [], useCases: [], interviewQuestions: [] } }), recommendation: 'Consider', must_have_score: 65, title_match_score: 65, experience_score: 65, status: 'completed', created_at: '2026-01-03' },
    { id: 4, batch_id: 'batch', candidate_name: 'Four strong', job_title: 'Engineer', key_skills: '[]', raw_json: JSON.stringify({ recommendationPolicy: RECOMMENDATION_POLICY, assessment: { requirements: ['cross-functional', 'kubernetes', 'prometheus', 'terraform'].map(requirement => ({ requirement, fit: 'strong', evidence: 'Relevant experience', evidenceSource: 'cv_excerpt' })).concat([{ requirement: 'github actions', fit: 'not_met' }]), reasons: [], useCases: [], interviewQuestions: [] } }), recommendation: 'Reject', must_have_score: 0, title_match_score: 0, experience_score: 0, status: 'completed', created_at: '2026-01-04' },
    { id: 5, batch_id: 'batch', candidate_name: 'Missing assessment', job_title: 'Engineer', key_skills: '["Python","SQL","Docker"]', raw_json: '{}', recommendation: 'Reject', must_have_score: 0, title_match_score: 0, experience_score: 0, status: 'completed', created_at: '2026-01-05' },
    { id: 6, batch_id: 'batch', candidate_name: 'Malformed assessment', job_title: 'Engineer', key_skills: '[]', raw_json: JSON.stringify({ assessment: { requirements: [null, { requirement: 'Python', fit: 'strong' }, { requirement: 'SQL', fit: null }], reasons: 'invalid', useCases: 'invalid' } }), recommendation: 'Reject', must_have_score: 0, title_match_score: 0, experience_score: 0, status: 'completed', created_at: '2026-01-06' },
  ];
  rows[0].raw_json = JSON.stringify({ ...JSON.parse(rows[0].raw_json), provider: 'openai' });
  rows[1].raw_json = JSON.stringify({ ...JSON.parse(rows[1].raw_json), mode: 'local', fallbackFrom: 'openai_invalid_response' });
  rows[3].raw_json = JSON.stringify({ ...JSON.parse(rows[3].raw_json), mode: 'local' });
  const database = {
    prepare(sql) {
      return {
        all() {
          if (sql.includes('LEFT JOIN candidates')) return rows.map(row => ({ ...row, candidate_id: null, pipeline_stage: null }));
          if (sql.includes('SELECT id FROM screenings')) return rows.map(row => ({ id: row.id }));
          return rows;
        },
        get(id) { return rows.find(row => row.id === Number(id)); },
        run() { return { changes: 0 }; },
      };
    },
  };
  const originalLoad = Module._load;
  let router;
  try {
    Module._load = function (request, parent, ...args) {
      if (request === '../db' && parent.filename.startsWith(require('node:path').resolve(__dirname, '..'))) return database;
      return originalLoad.call(this, request, parent, ...args);
    };
    router = require('./screen');
  } finally {
    Module._load = originalLoad;
  }

  function invoke(path, params = {}) {
    const handler = router.stack.find(layer => layer.route?.path === path).route.stack[0].handle;
    let response;
    handler({ params, query: {}, user: { id: 1 } }, { json(value) { response = value; } });
    return response;
  }

  const batch = invoke('/batch/:batchId', { batchId: 'batch' }).results;
  const history = invoke('/candidates').candidates;
  for (const [id, provider, fallback] of [[1, 'openai', false], [2, 'local', true], [3, 'unknown', false], [4, 'local', false]]) {
    for (const result of [batch.find(row => row.id === id), invoke('/screening/:id', { id }).screening, history.find(row => row.id === id)]) {
      assert.equal(result.screeningProvider, provider);
      assert.equal(result.openaiFallback, fallback);
    }
  }
  for (const [id, expected] of [[1, 'Consider'], [2, 'Review needed'], [3, 'Strong Hire'], [4, 'Strong Hire'], [5, 'Review needed'], [6, 'Review needed']]) {
    assert.equal(batch.find(row => row.id === id).recommendation, expected);
    assert.equal(invoke('/screening/:id', { id }).screening.recommendation, expected);
    assert.equal(history.find(row => row.id === id).recommendation, expected);
  }
  const previous = invoke('/screening/:id', { id: 2 }).screening;
  assert.equal(previous.unreliableEvidence, true);
  assert.equal(previous.assessment.requirements[0].fit, null);
  assert.equal(previous.assessment.reasons[0].evidenceSource, 'unavailable');
  assert.doesNotMatch(JSON.stringify(previous), /bjbj/);
  assert.match(rows[1].raw_json, /bjbj/);
  const fourStrong = invoke('/screening/:id', { id: 4 }).screening;
  assert.equal(fourStrong.assessment.requirements.filter(item => item.fit === 'strong').length, 4);
  assert.equal(invoke('/screening/:id', { id: 5 }).screening.assessment.requirements.length, 0);
  assert.ok(invoke('/screening/:id', { id: 6 }).screening.assessment.requirements.every(item => item.fit === null));
});