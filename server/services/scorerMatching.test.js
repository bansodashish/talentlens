const test = require('node:test');
const assert = require('node:assert/strict');
const { scoreCandidate } = require('./scorer');

test('matches whole skills and cites the matching CV line', () => {
  const result = scoreCandidate(
    'Jane Doe has excellent communication skills.\nExperienced in reporting and Excel.',
    'Requires Excel and reporting.'
  );
  const excel = result.assessment.requirements.find(item => item.requirement === 'excel');
  assert.equal(excel.fit, 'strong');
  assert.equal(excel.evidence, 'Experienced in reporting and Excel.');

  const missing = scoreCandidate(
    'Jane Doe has excellent communication skills and reporting experience.',
    'Requires Excel and reporting.'
  );
  assert.equal(missing.assessment.requirements.find(item => item.requirement === 'excel').fit, 'not_met');
  assert.deepEqual(missing.details.matchedSkills, ['reporting']);
});

test('matches punctuation-bearing technical skills without partial word matches', () => {
  const result = scoreCandidate(
    'Jane Doe has built solutions with C#, .NET, CI/CD and Node.js.',
    'Requires C#, .NET, CI/CD and Node.js.'
  );
  for (const skill of ['c#', '.net', 'ci/cd', 'node.js']) {
    assert.ok(result.details.matchedSkills.includes(skill), skill);
  }
});