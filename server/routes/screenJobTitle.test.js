const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const Database = require('better-sqlite3');

test('new screenings use the selected job title while retaining filename-based names', async () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE jobs (id INTEGER PRIMARY KEY, title TEXT, location TEXT, market TEXT, status TEXT, created_by INTEGER, updated_at TEXT);
    CREATE TABLE screenings (id INTEGER PRIMARY KEY, batch_id TEXT, file_name TEXT, candidate_name TEXT, candidate_id INTEGER, email TEXT, phone TEXT, current_role TEXT, years_experience REAL, key_skills TEXT, must_have_score INTEGER, nice_to_have_score INTEGER, title_match_score INTEGER, experience_score INTEGER, overall_score INTEGER, recommendation TEXT, summary TEXT, job_description TEXT, resume_text TEXT, raw_json TEXT, status TEXT, error_message TEXT, created_by INTEGER, job_title TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP, review_decision TEXT, reviewed_at TEXT);
    CREATE TABLE activities (type TEXT, description TEXT, entity_type TEXT, entity_id INTEGER, user_id INTEGER);
    INSERT INTO jobs (id, title, created_by) VALUES (1, 'Payroll Clerk', 1);
    INSERT INTO jobs (id, title, created_by) VALUES (2, 'Supply Chain Analyst', 1);
  `);
  const originalLoad = Module._load;
  let router;
  let aiArguments;
  let invalidAiResponse = false;
  let invalidReason;
  try {
    Module._load = function (request, parent, ...args) {
      if (request === '../db' && parent.filename.endsWith('/routes/screen.js')) return db;
      if (request === '../middleware/planLimits' && parent.filename.endsWith('/routes/screen.js')) return { limitScreenings: (req, res, next) => next() };
      if (request === '../services/cvParser' && parent.filename.endsWith('/routes/screen.js')) return { parseCV: async () => 'Jane Doe\nSupply Chain Analyst with reporting experience and excellent communication.' };
      if (request === '../services/openaiScorer' && parent.filename.endsWith('/routes/screen.js')) return { scoreWithOpenAI: async (...args) => {
        aiArguments = args;
        if (invalidAiResponse) throw Object.assign(new Error('OpenAI returned an invalid scoring response.'), { code: 'OPENAI_INVALID_RESPONSE', reason: invalidReason });
        return { details: { skills: 0.5, title: 0.5, experience: 0.5 }, assessment: { requirements: [], reasons: [], useCases: [], interviewQuestions: [] } };
      } };
      return originalLoad.call(this, request, parent, ...args);
    };
    router = require('./screen');
  } finally {
    Module._load = originalLoad;
  }
  const invoke = async (method, route, request) => {
    const handler = router.stack.find(layer => layer.route?.path === route && layer.route.methods[method]).route.stack.at(-1).handle;
    const response = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
    await handler({ user: { id: 1 }, params: {}, query: {}, body: {}, ...request }, response);
    return response;
  };
  const previousKey = process.env.OPENAI_API_KEY;
  try {
    const upload = await invoke('post', '/resume', {
      body: { job_id: 1, job_title: 'Wrong title', job_description: 'The role: Requires reporting and Excel.', mode: 'local' },
      files: [{ path: '/nonexistent-test-upload', originalname: 'CV Jane-Doe.txt' }],
    });
    let row;
    for (let attempt = 0; attempt < 50; attempt++) {
      await new Promise(resolve => setImmediate(resolve));
      row = db.prepare('SELECT * FROM screenings WHERE batch_id = ?').get(upload.body.batchId);
      if (row.status !== 'pending') break;
    }
    assert.equal(row.status, 'completed');
    const detail = await invoke('get', '/screening/:id', { params: { id: row.id } });
    const screening = detail.body.screening;
    assert.equal(screening.name, 'Jane Doe');
    assert.equal(screening.jobTitle, 'Payroll Clerk');
    assert.match(screening.summary, /Payroll Clerk/);
    assert.doesNotMatch(screening.summary, /for the Supply Chain Analyst role|The role role/i);
    assert.equal(screening.currentRole, '');
    assert.equal(screening.matchBreakdown.roleMatch, null);
    assert.equal(JSON.parse(row.raw_json).detectedRole, null);
    assert.ok(screening.assessment.useCases.length);
    assert.ok(screening.assessment.useCases.every(item => !/Supply Chain Analyst/i.test(item.useCase)));
    assert.equal(screening.assessment.requirements.find(item => item.requirement === 'excel').fit, 'not_met');

    const analystUpload = await invoke('post', '/resume', {
      body: { job_id: 2, job_title: 'Supply Chain Analyst', job_description: 'Requires reporting and Excel.', mode: 'local' },
      files: [{ path: '/nonexistent-test-upload', originalname: 'CV Jane-Doe.txt' }],
    });
    let analystRow;
    for (let attempt = 0; attempt < 50; attempt++) {
      await new Promise(resolve => setImmediate(resolve));
      analystRow = db.prepare('SELECT * FROM screenings WHERE batch_id = ?').get(analystUpload.body.batchId);
      if (analystRow.status !== 'pending') break;
    }
    assert.equal(analystRow.status, 'completed');
    assert.equal(JSON.parse(analystRow.raw_json).detectedRole, 'supply_chain_analyst');
    assert.equal(analystRow.current_role, '');

    process.env.OPENAI_API_KEY = 'test-key';
    const aiUpload = await invoke('post', '/resume', {
      body: { job_id: 1, job_title: 'Wrong title', job_description: 'Requires reporting and Excel.', mode: 'openai' },
      files: [{ path: '/nonexistent-test-upload', originalname: 'CV Jane-Doe.txt' }],
    });
    let aiRow;
    for (let attempt = 0; attempt < 50; attempt++) {
      await new Promise(resolve => setImmediate(resolve));
      aiRow = db.prepare('SELECT * FROM screenings WHERE batch_id = ?').get(aiUpload.body.batchId);
      if (aiRow.status !== 'pending') break;
    }
    assert.equal(aiRow.status, 'completed');
    assert.equal(aiRow.candidate_name, 'Jane Doe');
    assert.equal(aiArguments[2], null);
    assert.equal(aiArguments[3], 'Payroll Clerk');

    const repeatedUpload = await invoke('post', '/resume', {
      body: { job_id: 1, job_title: 'Wrong title', job_description: 'Requires reporting and Excel.', mode: 'openai' },
      files: [{ path: '/nonexistent-test-upload', originalname: 'CV Jane-Doe.txt' }],
    });
    assert.equal(repeatedUpload.statusCode, 202);
    assert.notEqual(repeatedUpload.body.batchId, aiUpload.body.batchId);
    let repeatedRow;
    for (let attempt = 0; attempt < 50; attempt++) {
      await new Promise(resolve => setImmediate(resolve));
      repeatedRow = db.prepare('SELECT * FROM screenings WHERE batch_id = ?').get(repeatedUpload.body.batchId);
      if (repeatedRow.status !== 'pending') break;
    }
    assert.equal(repeatedRow.status, 'completed');
    assert.equal(repeatedRow.resume_text, aiRow.resume_text);
    assert.equal(repeatedRow.job_description, aiRow.job_description);
    assert.equal(JSON.parse(repeatedRow.raw_json).provider, 'openai');

    invalidAiResponse = true;
    for (const [reason, expected] of [
      [undefined, /invalid.*retry/i],
      ['truncated', /output token limit/i],
      ['empty', /empty/i],
      ['invalid_json', /malformed JSON/i],
      ['invalid_scores', /missing or invalid scores/i],
      ['refused', /declined/i],
    ]) {
      invalidReason = reason;
      const invalidUpload = await invoke('post', '/resume', {
        body: { job_id: 1, job_title: 'Payroll Clerk', job_description: 'Requires reporting and Excel.', mode: 'openai' },
        files: [{ path: '/nonexistent-test-upload', originalname: 'CV Jane-Doe.txt' }],
      });
      let invalidRow;
      for (let attempt = 0; attempt < 50; attempt++) {
        await new Promise(resolve => setImmediate(resolve));
        invalidRow = db.prepare('SELECT * FROM screenings WHERE batch_id = ?').get(invalidUpload.body.batchId);
        if (invalidRow.status !== 'pending') break;
      }
      assert.equal(invalidRow.status, 'failed');
      assert.match(invalidRow.error_message, expected);
      assert.equal(invalidRow.raw_json, null);
    }
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    db.close();
  }
});