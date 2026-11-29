const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const Database = require('better-sqlite3');

test('dashboard, jobs and candidate detail use saved requirement recommendations', () => {
  const db = new Database(':memory:');
  db.exec(`
    CREATE TABLE users (id INTEGER, name TEXT);
    CREATE TABLE jobs (id INTEGER, title TEXT, location TEXT, market TEXT, status TEXT, created_by INTEGER, created_at TEXT, updated_at TEXT, description TEXT);
    CREATE TABLE candidates (id INTEGER, name TEXT, email TEXT, created_by INTEGER, created_at TEXT, market TEXT, job_title TEXT, pipeline_stage TEXT, current_title TEXT, ai_score REAL, source TEXT);
    CREATE TABLE screenings (id INTEGER, created_by INTEGER, status TEXT, job_title TEXT, batch_id TEXT, candidate_name TEXT, candidate_id INTEGER, file_name TEXT, email TEXT, raw_json TEXT, recommendation TEXT, must_have_score REAL, title_match_score REAL, experience_score REAL, resume_text TEXT, summary TEXT, overall_score REAL, key_skills TEXT, current_role TEXT, created_at TEXT);
    CREATE TABLE applications (id INTEGER, candidate_id INTEGER, job_id INTEGER, applied_at TEXT);
    CREATE TABLE cv_matches (id INTEGER, candidate_id INTEGER, job_id INTEGER, score_pct REAL, rating TEXT, label TEXT, provider TEXT, target_role TEXT, created_at TEXT);
    CREATE TABLE searches (id INTEGER, created_by INTEGER, job_title TEXT, location TEXT, market TEXT, results_count INTEGER, status TEXT, created_at TEXT);
    INSERT INTO users VALUES (1, 'User'), (2, 'Other');
    INSERT INTO jobs (id, title, status, created_by, created_at) VALUES (1, 'Engineer', 'active', 1, '2026-01-01');
    INSERT INTO candidates (id, name, email, created_by, created_at) VALUES (1, 'Candidate', 'candidate@example.com', 1, '2026-01-01');
    INSERT INTO candidates (id, name, created_by, created_at) VALUES (2, 'Daniela Laura Coman', 1, '2026-01-01');
  `);
  const requirements = ['Python', 'SQL', 'Docker'].map(requirement => ({ requirement, fit: 'strong' }));
  const raw = JSON.stringify({ assessment: { requirements } });
  const insert = db.prepare(`INSERT INTO screenings (id, created_by, status, job_title, batch_id, candidate_name, email, raw_json, recommendation, must_have_score, title_match_score, experience_score, created_at)
    VALUES (?, ?, ?, 'Engineer', 'batch', 'Candidate', 'candidate@example.com', ?, 'Consider', 65, 65, 65, '2026-01-02')`);
  insert.run(1, 1, 'completed', raw);
  insert.run(2, 2, 'completed', raw);
  insert.run(3, 1, 'pending', raw);
  insert.run(4, 1, 'completed', '{}');
  db.prepare("UPDATE screenings SET email = 'other@example.com' WHERE id = 4").run();
  db.prepare('UPDATE screenings SET candidate_id = 1 WHERE id = 1').run();

  const originalLoad = Module._load;
  let dashboard, jobs, candidates;
  try {
    Module._load = function (request, parent, ...args) {
      if (request === '../db' && parent.filename.startsWith(__dirname)) return db;
      return originalLoad.call(this, request, parent, ...args);
    };
    dashboard = require('./dashboard');
    jobs = require('./jobs');
    candidates = require('./candidates');
  } finally {
    Module._load = originalLoad;
  }

  function invoke(router, path, params = {}) {
    const handler = router.stack.find(layer => layer.route?.path === path && layer.route.methods.get).route.stack[0].handle;
    let response;
    handler({ params, query: {}, user: { id: 1 } }, { json(value) { response = value; } });
    return response;
  }
  try {
    const analytics = invoke(dashboard, '/analytics');
    assert.equal(analytics.stats.strongHireCount, 1);
    assert.equal(analytics.activeVacancies[0].strongMatches, 1);
    assert.equal(analytics.recommendations.find(row => row.label === 'Strong Hire').count, 1);
    assert.equal(analytics.recommendations.find(row => row.label === 'Review needed').count, 1);
    assert.equal(invoke(jobs, '/').jobs[0].strong_match_count, 1);
    assert.equal(invoke(candidates, '/:id', { id: 1 }).latestScreening.recommendation, 'Strong Hire');
    db.prepare("INSERT INTO screenings (id, created_by, status, job_title, batch_id, candidate_name, file_name, raw_json, recommendation, created_at) VALUES (5, 1, 'completed', 'Other', 'other', 'Legacy Name', 'CV Daniela-Laura-Coman.doc', '{}', 'Consider', '2026-01-03')").run();
    assert.equal(invoke(candidates, '/:id', { id: 2 }).latestScreening, null);
    db.prepare('UPDATE screenings SET candidate_id = 2 WHERE id = 5').run();
    assert.equal(invoke(candidates, '/:id', { id: 2 }).latestScreening.id, 5);
    db.prepare("INSERT INTO screenings (id, created_by, status, job_title, batch_id, candidate_name, file_name, resume_text, overall_score, created_at) VALUES (6, 1, 'completed', 'Other', 'numeric', '6', 'resume 6.pdf', ?, 100, '2026-01-04')").run('Jane Doe\nExperienced software engineer with technical skills.');
    const overview = invoke(dashboard, '/analytics');
    assert.equal(overview.recentScreenings.find(row => row.batch_id === 'numeric').top_candidate, 'Jane Doe');
    assert.equal(overview.topCandidates.find(row => row.id === 6 && row.kind === 'screening').name, 'Jane Doe');
    assert.equal('resume_text' in overview.topCandidates.find(row => row.id === 6 && row.kind === 'screening'), false);
    assert.equal(db.prepare('SELECT recommendation FROM screenings WHERE id = 1').get().recommendation, 'Consider');
  } finally {
    db.close();
  }
});