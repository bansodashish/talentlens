const test = require('node:test');
const assert = require('node:assert/strict');
const { scoreCandidate } = require('./scorer');
const { isCorruptText, validateScreeningText } = require('./cvTextQuality');
const { parseCV } = require('./cvParser');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

test('does not present a corrupt matching line as a CV excerpt', () => {
  const corrupt = '> bjbj o {k {k $ ! ! 5 5 5 5 5 8 16 6 L 5 Yg | 8 : C8 C8 ; ; ; f f f f f excel > > > ; 5 C8 f > ; f > > b d C8 e';
  const result = scoreCandidate(corrupt, '', 'supply_chain_analyst');
  assert.ok(result.assessment.reasons.length > 0);
  assert.ok(result.assessment.reasons.every(reason => reason.evidence !== corrupt && reason.evidenceSource !== 'cv_excerpt'));
});

test('detects damaged text without rejecting readable multilingual and technical text', () => {
  assert.equal(isCorruptText('CV\n> bjbj o {k {k $ ! ! 5 5 5 5 5 8 16 6 L 5 Yg | 8 : C8 C8 ; ; ; f f f f excel > > > ; 5 C8 f > ; f > > b d C8 e'), true);
  assert.equal(isCorruptText('Jos\u00e9 Garc\u00eda\nD\u00e9veloppeur: C++, C#, .NET, CI/CD, SQL et AWS.\n\u5de5\u7a0b\u5e08\u3001\u30c7\u30fc\u30bf\u5206\u6790\u306e\u7d4c\u9a13'), false);
  assert.equal(isCorruptText('Relevant experience\nBuilt Kubernetes services using Python and SQL.'), false);
  assert.equal(isCorruptText('Invalid text \uFFFD here'), true);
  assert.throws(() => validateScreeningText('CV\n> bjbj o {k {k $ ! ! 5 5 5 5 5 8 16 6 L 5 Yg | 8 : C8 C8 ; ; ; f f f f excel > > > ; 5 C8 f > ; f > > b d C8 e'), /unreadable/);
  assert.throws(() => validateScreeningText(''), /OCR/);
  assert.doesNotThrow(() => validateScreeningText('Relevant experience\nBuilt Kubernetes services using Python and SQL.'));
});

test('screening rejects legacy DOC and invalid UTF-8 while retaining readable TXT', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'cv-quality-'));
  const file = path.join(directory, 'upload');
  try {
    fs.writeFileSync(file, Buffer.from([0xff, 0xfe, 0x80]));
    await assert.rejects(parseCV(file, 'resume.doc', { screening: true }), /DOCX.*PDF/);
    await assert.rejects(parseCV(file, 'resume.txt', { screening: true }), /UTF-8/);
    fs.writeFileSync(file, 'Jos\u00e9 works with Python and Kubernetes.', 'utf8');
    assert.match(await parseCV(file, 'resume.txt', { screening: true }), /Jos\u00e9/);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});