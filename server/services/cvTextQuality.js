function isCorruptText(text) {
  if (typeof text !== 'string' || !text.trim()) return false;
  if (/[\uFFFD\u0000-\u0008\u000B\u000C\u000E-\u001F]/u.test(text)) return true;
  const lines = text.split(/\r?\n/).filter(line => line.trim().length >= 35);
  return lines.some(line => {
    const tokens = line.trim().split(/\s+/u);
    if (tokens.length < 12) return false;
    const fragments = tokens.filter(token => /^[\p{L}\p{N}]{1,2}$/u.test(token) || /^[^\p{L}\p{N}]+$/u.test(token));
    return fragments.length / tokens.length >= 0.65;
  });
}

function validateScreeningText(text) {
  if (!text || text.trim().length < 20) {
    throw new Error('Could not extract readable text. Please upload a DOCX, UTF-8 TXT, or text-based PDF; scanned PDFs may need OCR.');
  }
  if (isCorruptText(text)) throw new Error('The extracted CV text is unreadable. Please upload a readable DOCX, UTF-8 TXT, or text-based PDF.');
}

module.exports = { isCorruptText, validateScreeningText };