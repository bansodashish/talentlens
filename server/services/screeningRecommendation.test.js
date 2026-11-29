const test = require('node:test');
const assert = require('node:assert/strict');
const { RECOMMENDATION_POLICY, recommendationFromAssessment, recommendationForSavedScreening, recommendationForScreeningRow } = require('./screeningRecommendation');

test('recommendation follows the number of strong requirements', () => {
  for (const [strongCount, expected] of [[0, 'Reject'], [1, 'Consider'], [2, 'Consider'], [3, 'Strong Hire'], [4, 'Strong Hire'], [5, 'Strong Hire']]) {
    const requirements = Array.from({ length: strongCount }, (_, index) => ({ requirement: `Skill ${index}`, fit: 'strong' }));
    requirements.push({ requirement: 'Other skill', fit: 'partial' }, { requirement: 'Another skill', fit: 'not_met' });
    assert.equal(recommendationFromAssessment({ requirements }), expected);
  }
});

test('missing or malformed requirements need review', () => {
  for (const assessment of [null, {}, { requirements: [] }, { requirements: [{}] }, { requirements: [{ requirement: 'Skill', fit: 'unknown' }] }]) {
    assert.equal(recommendationFromAssessment(assessment), 'Review needed');
  }
});

test('saved screenings use assessed requirements and require review for missing data', () => {
  const versioned = JSON.stringify({ recommendationPolicy: RECOMMENDATION_POLICY });
  assert.equal(recommendationForSavedScreening(versioned), 'Review needed');
  assert.equal(recommendationForSavedScreening('{}'), 'Review needed');
  assert.equal(recommendationForSavedScreening('invalid'), 'Review needed');
  for (const [count, expected] of [[0, 'Reject'], [1, 'Consider'], [2, 'Consider'], [3, 'Strong Hire'], [4, 'Strong Hire'], [5, 'Strong Hire']]) {
    const requirements = Array.from({ length: count }, (_, index) => ({ requirement: `Skill ${index}`, fit: 'strong' }));
    requirements.push({ requirement: 'Other skill', fit: 'not_met' });
    for (const policy of [undefined, RECOMMENDATION_POLICY]) {
      assert.equal(recommendationForScreeningRow({ raw_json: JSON.stringify({ recommendationPolicy: policy, assessment: { requirements } }), recommendation: 'Reject', must_have_score: 0, title_match_score: 0, experience_score: 0 }), expected);
    }
  }
  const invalid = JSON.stringify({ assessment: { requirements: [{ requirement: 'Skill', fit: null }] } });
  assert.equal(recommendationForSavedScreening(invalid), 'Review needed');
});

test('unreadable saved text and reason evidence do not trigger reassessment', () => {
  const requirements = ['Python', 'SQL', 'Docker'].map(requirement => ({ requirement, fit: 'strong' }));
  const row = { raw_json: JSON.stringify({ assessment: { requirements } }), recommendation: 'Consider', must_have_score: 65, title_match_score: 65, experience_score: 65 };
  assert.equal(recommendationForScreeningRow(row), 'Strong Hire');
  assert.equal(recommendationForScreeningRow({ ...row, resume_text: 'unreadable\uFFFDtext' }), 'Review needed');
  assert.equal(recommendationForScreeningRow({ ...row, summary: 'unreadable\uFFFDtext' }), 'Review needed');
  assert.equal(recommendationForScreeningRow({ ...row, raw_json: JSON.stringify({ assessment: { requirements, reasons: [{ evidence: 'unreadable\uFFFDtext' }] } }) }), 'Review needed');
});