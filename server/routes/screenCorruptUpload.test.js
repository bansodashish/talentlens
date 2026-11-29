const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');

test('local and AI uploads fail before scoring corrupt extracted text', async () => {
  const corrupt = '> bjbj o {k {k $ ! ! 5 5 5 5 5 8 16 6 L 5 Yg | 8 : C8 C8 ; ; ; f f f f excel > > > ; 5 C8 f > ; f > > b d C8 e';
  let resolveFailure;
  let scored = false;
  const database = {
    prepare(sql) {
      return {
        run(...values) {
          if (sql.includes("status = 'failed'") && resolveFailure) resolveFailure(values);
          if (sql.includes("status = 'completed'")) scored = true;
          return { lastInsertRowid: 1, changes: 0 };
        },
        get() { return null; },
        all() { return []; },
      };
    },
  };
  const originalLoad = Module._load;
  let router;
  try {
    Module._load = function (request, parent, ...args) {
      if (request === '../db' && parent.filename.startsWith(path.resolve(__dirname, '..'))) return database;
      if (request === '../services/cvParser' && parent.filename.endsWith('/routes/screen.js')) return { parseCV: async () => corrupt };
      if (request === '../services/openaiScorer' && parent.filename.endsWith('/routes/screen.js')) return { scoreWithOpenAI: async () => { scored = true; throw new Error('unexpected scoring'); } };
      return originalLoad.call(this, request, parent, ...args);
    };
    router = require('./screen');
  } finally {
    Module._load = originalLoad;
  }
  const handler = router.stack.find(layer => layer.route?.path === '/resume').route.stack.at(-1).handle;
  const previousKey = process.env.OPENAI_API_KEY;
  process.env.OPENAI_API_KEY = 'test-key';
  try {
    for (const mode of ['local', 'openai']) {
      const failed = new Promise(resolve => { resolveFailure = resolve; });
      await handler({ body: { job_title: 'Engineer', job_description: 'Excel skills required', mode }, files: [{ path: '/nonexistent-test-upload', originalname: 'cv.pdf' }], user: { id: 1 } }, { status() { return this; }, json() {} });
      const failure = await failed;
      assert.match(failure[0], /unreadable/i);
      assert.equal(scored, false);
    }
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
  }
});