const test = require('node:test');
const assert = require('node:assert/strict');
const { nameFromResumeFilename } = require('./resumeName');

test('derives readable names from resume filenames', () => {
  assert.equal(nameFromResumeFilename('CV Daniela-Laura-Coman.doc'), 'Daniela Laura Coman');
  assert.equal(nameFromResumeFilename('Jane_Doe_resume.PDF'), 'Jane Doe');
  assert.equal(nameFromResumeFilename('C:\\uploads\\CV Élodie_O’Neill.docx'), 'Élodie O Neill');
  assert.equal(nameFromResumeFilename('cv.pdf'), '');
  assert.equal(nameFromResumeFilename('resume 6.pdf'), '');
  assert.equal(nameFromResumeFilename('Jane Doe 2.pdf'), 'Jane Doe 2');
  assert.equal(nameFromResumeFilename('---.pdf'), '');
  assert.equal(nameFromResumeFilename(null), '');
});