/**
 * CV Parser Service
 * Extracts plain text from PDF, DOCX, DOC, and TXT files.
 * Used by the candidates route on CV upload, and the cv-match route.
 */
const path = require('path');
const fs = require('fs');

async function parseCV(filePath, originalName = '', options = {}) {
  // Prefer extension from the original filename — multer stores temp files
  // without an extension, so path.extname(filePath) is often empty.
  const ext = (
    path.extname(originalName).toLowerCase() ||
    path.extname(filePath).toLowerCase()
  );

  if (ext === '.pdf') {
    const pdfParse = require('pdf-parse');
    const buffer = fs.readFileSync(filePath);
    const data = await pdfParse(buffer);
    return data.text || '';
  }

  if (ext === '.docx') {
    const mammoth = require('mammoth');
    const result = await mammoth.extractRawText({ path: filePath });
    return result.value || '';
  }

  if (ext === '.doc') {
    if (options.screening) throw new Error('Older .doc files cannot be screened reliably. Please upload a DOCX, text-based PDF, or UTF-8 TXT file.');
    // Fallback: read as buffer and extract printable ASCII
    const buffer = fs.readFileSync(filePath);
    const text = buffer
      .toString('latin1')
      .replace(/[^\x20-\x7E\n\r\t]/g, ' ')
      .replace(/ {3,}/g, ' ')
      .trim();
    return text;
  }

  if (['.txt', '.rtf', '.md'].includes(ext)) {
    if (options.screening && ext === '.txt') {
      try {
        return new TextDecoder('utf-8', { fatal: true }).decode(fs.readFileSync(filePath));
      } catch (error) {
        if (error.code !== 'ERR_ENCODING_INVALID_ENCODED_DATA') throw error;
        throw new Error('Could not read the TXT encoding. Please upload a UTF-8 TXT, DOCX, or text-based PDF file.');
      }
    }
    return fs.readFileSync(filePath, 'utf8');
  }

  // Last-resort: sniff PDF magic bytes regardless of extension.
  try {
    const buf = fs.readFileSync(filePath);
    if (buf.slice(0, 4).toString() === '%PDF') {
      const pdfParse = require('pdf-parse');
      const data = await pdfParse(buf);
      return data.text || '';
    }
  } catch (_) { /* ignore */ }

  return '';
}

module.exports = { parseCV };
