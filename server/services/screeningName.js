const { nameFromResumeFilename } = require('../utils/resumeName');
const { extractContact } = require('./scorer');
const { isCorruptText } = require('./cvTextQuality');

function resolveScreeningName({ file_name, candidate_name, resume_text }) {
  const filenameName = nameFromResumeFilename(file_name);
  if (filenameName) return filenameName;
  const savedName = typeof candidate_name === 'string' ? candidate_name.trim() : '';
  if (savedName && !/^unnamed candidate$/i.test(savedName) && nameFromResumeFilename(savedName)) return savedName;
  if (typeof resume_text !== 'string' || !resume_text.trim() || isCorruptText(resume_text)) return '';
  return extractContact(resume_text).name;
}

module.exports = { resolveScreeningName };