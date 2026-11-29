const path = require('path');

function nameFromResumeFilename(filename) {
  if (typeof filename !== 'string' || !filename.trim()) return '';
  const basename = path.posix.basename(filename.replace(/\\/g, '/'));
  const stem = basename.slice(0, basename.length - path.extname(basename).length);
  const words = stem.replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim().split(/\s+/u).filter(Boolean);
  while (words.length && /^(cv|resume|résumé)$/iu.test(words[0])) words.shift();
  while (words.length && /^(cv|resume|résumé)$/iu.test(words[words.length - 1])) words.pop();
  const name = words.join(' ');
  return /\p{L}/u.test(name) ? name : '';
}

module.exports = { nameFromResumeFilename };