const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const Database = require('better-sqlite3');

test('screening names preserve legacy candidate links and deleted jobs stay deleted', async () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE jobs (id INTEGER PRIMARY KEY, title TEXT, location TEXT, market TEXT, status TEXT, created_by INTEGER, updated_at TEXT);
    CREATE TABLE screenings (id INTEGER PRIMARY KEY, batch_id TEXT, file_name TEXT, candidate_name TEXT, candidate_id INTEGER REFERENCES candidates(id) ON DELETE SET NULL, email TEXT, phone TEXT, current_role TEXT, years_experience REAL, key_skills TEXT, must_have_score INTEGER, nice_to_have_score INTEGER, title_match_score INTEGER, experience_score INTEGER, overall_score INTEGER, recommendation TEXT, summary TEXT, job_description TEXT, resume_text TEXT, raw_json TEXT, status TEXT, error_message TEXT, created_by INTEGER, job_title TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP, review_decision TEXT, reviewed_at TEXT);
    CREATE TABLE candidates (id INTEGER PRIMARY KEY, name TEXT, email TEXT, phone TEXT, current_title TEXT, source TEXT, job_title TEXT, pipeline_stage TEXT, created_by INTEGER, updated_at TEXT);
    CREATE TABLE applications (id INTEGER PRIMARY KEY, job_id INTEGER REFERENCES jobs(id), candidate_id INTEGER REFERENCES candidates(id));
    CREATE TABLE cv_matches (id INTEGER PRIMARY KEY, job_id INTEGER REFERENCES jobs(id), candidate_id INTEGER REFERENCES candidates(id));
    CREATE TABLE activities (type TEXT, description TEXT, entity_type TEXT, entity_id INTEGER, user_id INTEGER);
    INSERT INTO jobs (id, title, created_by) VALUES (1, 'Engineer', 1);
    INSERT INTO candidates (id, name, created_by, pipeline_stage) VALUES (1, 'Original Name', 1, 'shortlisted');
    INSERT INTO candidates (id, name, created_by) VALUES (2, 'Daniela Laura Coman', 1), (3, 'Daniela Laura Coman', 2);
    INSERT INTO screenings (id, batch_id, file_name, candidate_name, email, job_title, status, created_by, key_skills, raw_json, created_at)
            VALUES (1, 'old', 'CV Daniela-Laura-Coman.doc', 'Original Name', '', 'Engineer', 'completed', 1, '[]', '{}', '2026-01-01'),
              (2, 'old2', 'CV Daniela-Laura-Coman.doc', 'Original Name', '', 'Engineer', 'completed', 1, '[]', '{}', '2026-01-02');
  `);
  let releaseParse;
  const parsePromise = new Promise(resolve => { releaseParse = resolve; });
  const originalLoad = Module._load;
  let screen, jobs;
  try {
    Module._load = function (request, parent, ...args) {
      if (request === '../db' && parent.filename.includes('/routes/')) return db;
      if (request === '../middleware/planLimits' && parent.filename.endsWith('/routes/screen.js')) return { limitScreenings: (req, res, next) => next() };
      if (request === '../services/cvParser' && parent.filename.endsWith('/routes/screen.js')) return { parseCV: () => parsePromise };
      if (request === '../services/openaiScorer' && parent.filename.endsWith('/routes/screen.js')) return { scoreWithOpenAI: async () => ({ details: { skills: 0.5, matchedSkills: [] }, assessment: { requirements: [], reasons: [], useCases: [], interviewQuestions: [] } }) };
      return originalLoad.call(this, request, parent, ...args);
    };
    screen = require('./screen');
    jobs = require('./jobs');
  } finally {
    Module._load = originalLoad;
  }
  const invoke = async (router, method, route, req) => {
    const handler = router.stack.find(layer => layer.route?.path === route && layer.route.methods[method]).route.stack.at(-1).handle;
    const response = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
    await handler({ user: { id: 1 }, params: {}, query: {}, body: {}, ...req }, response);
    return response;
  };
  const previousKey = process.env.OPENAI_API_KEY;
  try {
    db.prepare(`INSERT INTO screenings (id, batch_id, file_name, candidate_name, job_title, status, created_by, key_skills, raw_json, resume_text)
      VALUES (20, 'numeric', 'resume 6.pdf', '6', 'Engineer', 'completed', 1, '[]', '{}', 'Jane Doe\nExperienced software engineer with technical skills.')`).run();
    const numericDetail = await invoke(screen, 'get', '/screening/:id', { params: { id: 20 } });
    assert.equal(numericDetail.body.screening.name, 'Jane Doe');
    const numericHistory = await invoke(screen, 'get', '/candidates', { query: { q: 'Jane Doe' } });
    assert.equal(numericHistory.body.candidates.find(candidate => candidate.id === 20).name, 'Jane Doe');
    db.prepare("INSERT INTO candidates (id, name, created_by) VALUES (19, 'Unnamed candidate', 1)").run();
    db.prepare("INSERT INTO screenings (id, batch_id, file_name, candidate_name, job_title, status, created_by, resume_text) VALUES (21, 'unknown', 'resume 6.pdf', 'Unnamed candidate', 'Engineer', 'completed', 1, ?)").run('Jane Doe\uFFFD unreadable');
    const unknownDetail = await invoke(screen, 'get', '/screening/:id', { params: { id: 21 } });
    assert.equal(unknownDetail.body.screening.name, '');
    const unknownDecision = await invoke(screen, 'patch', '/screening/:id/decision', { params: { id: 21 }, body: { decision: 'shortlisted' } });
    assert.equal(unknownDecision.body.createdCandidate, true);
    assert.notEqual(unknownDecision.body.candidateId, 19);
    const detail = await invoke(screen, 'get', '/screening/:id', { params: { id: 1 } });
    assert.equal(detail.body.screening.name, 'Daniela Laura Coman');
    const history = await invoke(screen, 'get', '/candidates', { query: { q: 'Daniela Laura' } });
    assert.equal(history.body.candidates.length, 2);
    assert.equal(history.body.candidates[0].candidateId, null);
    const decision = await invoke(screen, 'patch', '/screening/:id/decision', { params: { id: 1 }, body: { decision: 'shortlisted' } });
    assert.equal(decision.statusCode, 409);
    assert.deepEqual(decision.body.candidates.map(candidate => candidate.id).sort(), [1, 2]);
    const unauthorized = await invoke(screen, 'patch', '/screening/:id/decision', { params: { id: 1 }, body: { decision: 'shortlisted', candidateId: 3 } });
    assert.equal(unauthorized.statusCode, 400);
    const confirmed = await invoke(screen, 'patch', '/screening/:id/decision', { params: { id: 1 }, body: { decision: 'shortlisted', candidateId: 1 } });
    assert.equal(confirmed.body.candidateId, 1);
    assert.equal(db.prepare('SELECT candidate_id FROM screenings WHERE id = 1').get().candidate_id, 1);
    const repeated = await invoke(screen, 'patch', '/screening/:id/decision', { params: { id: 1 }, body: { decision: 'shortlisted' } });
    assert.equal(repeated.body.candidateId, 1);
    const newProfile = await invoke(screen, 'patch', '/screening/:id/decision', { params: { id: 2 }, body: { decision: 'shortlisted', createNew: true } });
    assert.equal(newProfile.body.createdCandidate, true);
    assert.notEqual(newProfile.body.candidateId, 1);
    assert.notEqual(newProfile.body.candidateId, 2);
    assert.equal(db.prepare('SELECT name FROM candidates WHERE id = ?').get(newProfile.body.candidateId).name, 'Daniela Laura Coman');
    const linkedHistory = await invoke(screen, 'get', '/candidates', { query: { q: 'Daniela Laura' } });
    assert.equal(linkedHistory.body.candidates.find(item => item.id === 1).candidateId, 1);
    assert.equal(linkedHistory.body.candidates.find(item => item.id === 2).candidateId, newProfile.body.candidateId);
    assert.equal(db.prepare('SELECT name FROM candidates WHERE id = 1').get().name, 'Original Name');
    db.prepare('DELETE FROM candidates WHERE id = ?').run(newProfile.body.candidateId);
    assert.equal(db.prepare('SELECT candidate_id FROM screenings WHERE id = 2').get().candidate_id, null);
    db.prepare("UPDATE candidates SET email = 'jane@example.com' WHERE id = 2").run();
    db.prepare("INSERT INTO screenings (id, batch_id, candidate_name, email, job_title, status, created_by) VALUES (10, 'email', 'Jane Doe', ' JANE@example.com ', 'Engineer', 'completed', 1)").run();
    const emailMatch = await invoke(screen, 'patch', '/screening/:id/decision', { params: { id: 10 }, body: { decision: 'shortlisted' } });
    assert.equal(emailMatch.body.candidateId, 2);
    db.prepare("INSERT INTO candidates (id, name, email, created_by) VALUES (11, 'Jane Doe', 'jane@example.com', 1)").run();
    db.prepare("INSERT INTO screenings (id, batch_id, candidate_name, email, job_title, status, created_by) VALUES (11, 'email2', 'Jane Doe', 'jane@example.com', 'Engineer', 'completed', 1)").run();
    const ambiguousEmail = await invoke(screen, 'patch', '/screening/:id/decision', { params: { id: 11 }, body: { decision: 'shortlisted' } });
    assert.equal(ambiguousEmail.statusCode, 409);
    assert.equal(ambiguousEmail.body.candidates.length, 2);
    const recoveredNameMatch = await invoke(screen, 'patch', '/screening/:id/decision', { params: { id: 20 }, body: { decision: 'shortlisted' } });
    assert.equal(recoveredNameMatch.statusCode, 409);
    assert.deepEqual(recoveredNameMatch.body.candidates.map(candidate => candidate.id), [11]);

    const upload = await invoke(screen, 'post', '/resume', { body: { job_id: 1, job_title: 'Engineer', job_description: 'Experienced engineer required' }, files: [{ path: '/nonexistent-test-upload', originalname: 'CV Jane-Doe.txt' }] });
    assert.equal(upload.statusCode, 202);
    assert.equal(db.prepare('SELECT candidate_name FROM screenings WHERE batch_id = ?').get(upload.body.batchId).candidate_name, 'Jane Doe');
    await invoke(jobs, 'delete', '/:id', { params: { id: 1 } });
    releaseParse('Jane Doe\nExperienced software engineer with excellent technical skills.');
    await new Promise(resolve => setImmediate(resolve));
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM jobs').get().count, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM screenings').get().count, 0);
    const missing = await invoke(screen, 'get', '/batch/:batchId', { params: { batchId: upload.body.batchId } });
    assert.equal(missing.statusCode, 404);
    const deletedUpload = await invoke(screen, 'post', '/resume', { body: { job_id: 1, job_title: 'Engineer', job_description: 'Experienced engineer required' }, files: [{ path: '/nonexistent-test-upload', originalname: 'Jane.txt' }] });
    assert.equal(deletedUpload.statusCode, 404);

    db.prepare("INSERT INTO jobs (id, title, created_by) VALUES (2, 'Engineer', 1)").run();
    process.env.OPENAI_API_KEY = 'test-key';
    for (const [mode, originalname] of [['local', 'CV Jane-Doe.txt'], ['local', 'resume 6.txt'], ['openai', 'CV Jane-Doe.txt'], ['openai', 'resume 6.txt']]) {
      const next = await invoke(screen, 'post', '/resume', { body: { job_id: 2, job_title: 'Engineer', job_description: 'Experienced engineer required', mode }, files: [{ path: '/nonexistent-test-upload', originalname }] });
      let row;
      for (let attempt = 0; attempt < 50; attempt++) {
        await new Promise(resolve => setImmediate(resolve));
        row = db.prepare('SELECT candidate_name, status FROM screenings WHERE batch_id = ?').get(next.body.batchId);
        if (row.status !== 'pending') break;
      }
      assert.equal(row.status, 'completed', mode);
      assert.equal(row.candidate_name, 'Jane Doe', mode);
    }
  } finally {
    if (previousKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = previousKey;
    db.close();
  }
});