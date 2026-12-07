const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const Database = require('better-sqlite3');

test('job deletion removes exclusive candidates and preserves shared or ambiguous candidates atomically', () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE jobs (id INTEGER PRIMARY KEY, title TEXT, created_by INTEGER);
    CREATE TABLE candidates (id INTEGER PRIMARY KEY, job_title TEXT, pipeline_stage TEXT, created_by INTEGER, updated_at TEXT);
    CREATE TABLE applications (id INTEGER PRIMARY KEY, job_id INTEGER REFERENCES jobs(id), candidate_id INTEGER REFERENCES candidates(id));
    CREATE TABLE cv_matches (id INTEGER PRIMARY KEY, job_id INTEGER REFERENCES jobs(id), candidate_id INTEGER REFERENCES candidates(id));
    CREATE TABLE screenings (id INTEGER PRIMARY KEY, job_title TEXT, candidate_id INTEGER REFERENCES candidates(id) ON DELETE SET NULL, created_by INTEGER, status TEXT);
    CREATE TABLE activities (id INTEGER PRIMARY KEY, entity_type TEXT, entity_id INTEGER, user_id INTEGER);
    INSERT INTO jobs VALUES (1, 'Payroll Clerk', 1), (2, 'Engineer', 1), (3, 'Payroll Clerk', 2);
    INSERT INTO candidates VALUES
      (1, 'Payroll Clerk', 'shortlisted', 1, NULL),
      (2, 'Payroll Clerk', 'interview', 1, NULL),
      (3, 'Engineer', 'offer', 1, NULL),
      (4, 'Payroll Clerk', 'shortlisted', 2, NULL),
      (5, NULL, 'shortlisted', 1, NULL),
      (6, 'Payroll Clerk', 'contacted', 1, NULL);
    INSERT INTO applications VALUES (1, 1, 1), (2, 1, 2), (3, 2, 2), (4, 3, 4), (5, 1, 6);
    INSERT INTO cv_matches VALUES (1, 1, 1), (2, 1, 3), (3, NULL, 5), (4, NULL, 6);
    INSERT INTO screenings VALUES (1, 'Payroll Clerk', 1, 1, 'completed'),
      (2, 'Payroll Clerk', 2, 1, 'completed'), (3, 'Engineer', 2, 1, 'completed'),
      (4, 'Payroll Clerk', 4, 2, 'completed'), (5, NULL, 5, 1, 'completed');
    INSERT INTO activities VALUES (1, 'job', 1, 1), (2, 'application', 1, 1),
      (3, 'candidate', 1, 1), (4, 'candidate', 2, 1), (5, 'job', 3, 2);
  `);
  const originalLoad = Module._load;
  let router;
  try {
    Module._load = function (request, parent, ...args) {
      if (request === '../db' && parent.filename.endsWith('/routes/jobs.js')) return db;
      return originalLoad.call(this, request, parent, ...args);
    };
    router = require('./jobs');
  } finally {
    Module._load = originalLoad;
  }
  const handler = router.stack.find(layer => layer.route?.path === '/:id' && layer.route.methods.delete).route.stack[0].handle;
  const invoke = () => {
    const response = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
    handler({ params: { id: 1 }, user: { id: 1 } }, response);
    return response;
  };
  try {
    db.exec("CREATE TRIGGER prevent_job_delete BEFORE DELETE ON jobs BEGIN SELECT RAISE(ABORT, 'blocked'); END;");
    assert.throws(invoke, /blocked/);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM candidates').get().count, 6);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM activities').get().count, 5);
    db.exec('DROP TRIGGER prevent_job_delete');
    assert.equal(invoke().statusCode, 200);
    assert.equal(db.prepare('SELECT id FROM candidates WHERE id = 1').get(), undefined);
    assert.deepEqual(db.prepare('SELECT job_title, pipeline_stage FROM candidates WHERE id = 2').get(), { job_title: null, pipeline_stage: 'interview' });
    assert.equal(db.prepare('SELECT job_title FROM candidates WHERE id = 3').get().job_title, 'Engineer');
    assert.ok(db.prepare('SELECT id FROM candidates WHERE id = 4').get());
    assert.ok(db.prepare('SELECT id FROM candidates WHERE id = 5').get());
    assert.deepEqual(db.prepare('SELECT job_title, pipeline_stage FROM candidates WHERE id = 6').get(), { job_title: null, pipeline_stage: 'contacted' });
    assert.deepEqual(db.prepare('SELECT id FROM activities ORDER BY id').all().map(row => row.id), [4, 5]);
    assert.deepEqual(db.prepare('SELECT id FROM screenings ORDER BY id').all().map(row => row.id), [3, 4, 5]);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM applications WHERE job_id = 2').get().count, 1);
  } finally {
    db.close();
  }
});