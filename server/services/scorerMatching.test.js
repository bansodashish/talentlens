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

test('identifies payroll requirements without treating the rest of the team as a skill', () => {
  const result = scoreCandidate(
    'Processed client payroll and PAYE. Managed auto enrolment and pension contributions.',
    'Process client payroll, PAYE and auto-enrolment using KeyPay. Seek guidance from the rest of the team.'
  );
  assert.ok(!result.details.requiredSkills.includes('rest'));
  assert.ok(result.details.matchedSkills.includes('payroll'));
  assert.ok(result.details.matchedSkills.includes('paye'));
  assert.ok(result.details.matchedSkills.includes('auto-enrolment'));
  assert.ok(result.details.missingSkills.includes('keypay'));
  assert.ok(result.assessment.interviewQuestions.every(item => !/\brest\b/i.test(item.question)));
});

test('recognizes REST APIs in software roles without treating ordinary rest as evidence', () => {
  const matched = scoreCandidate('Built REST APIs and maintained production services.', 'Experience building REST APIs required.');
  assert.ok(matched.details.matchedSkills.includes('rest'));

  const missing = scoreCandidate('Worked with the rest of the team on production services.', 'Experience building REST APIs required.');
  assert.ok(missing.details.missingSkills.includes('rest'));
});