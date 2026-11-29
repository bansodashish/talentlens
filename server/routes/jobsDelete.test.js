const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const Database = require('better-sqlite3');

test('job deletion removes linked data atomically and preserves shared history', () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE jobs (id INTEGER PRIMARY KEY, title TEXT, created_by INTEGER);
    CREATE TABLE screenings (id INTEGER, job_title TEXT, created_by INTEGER, status TEXT);
    CREATE TABLE applications (job_id INTEGER REFERENCES jobs(id));
    CREATE TABLE cv_matches (job_id INTEGER REFERENCES jobs(id));
    CREATE TABLE candidates (id INTEGER);
    INSERT INTO jobs VALUES (1, ' Engineer ', 1), (2, 'engineer', 1), (3, 'Engineer', 2);
    INSERT INTO screenings VALUES (1, 'ENGINEER', 1, 'completed'), (2, 'Engineer', 1, 'pending'), (3, 'Engineer', 2, 'completed');
    INSERT INTO applications VALUES (1), (2);
    INSERT INTO cv_matches VALUES (1), (2);
    INSERT INTO candidates VALUES (1);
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
  const invoke = (id, userId = 1) => {
    const response = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
    handler({ params: { id }, user: { id: userId } }, response);
    return response;
  };
  try {
    assert.equal(invoke(3).statusCode, 404);
    assert.equal(invoke(1).statusCode, 200);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM screenings WHERE created_by = 1').get().count, 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM applications WHERE job_id = 1').get().count, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM cv_matches WHERE job_id = 1').get().count, 0);
    db.exec("CREATE TRIGGER prevent_job_delete BEFORE DELETE ON jobs BEGIN SELECT RAISE(ABORT, 'blocked'); END;");
    assert.throws(() => invoke(2), /blocked/);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM screenings WHERE created_by = 1').get().count, 2);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM applications WHERE job_id = 2').get().count, 1);
    db.exec('DROP TRIGGER prevent_job_delete');
    assert.equal(invoke(2).statusCode, 200);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM screenings WHERE created_by = 1').get().count, 0);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM screenings WHERE created_by = 2').get().count, 1);
    assert.equal(db.prepare('SELECT COUNT(*) AS count FROM candidates').get().count, 1);
  } finally {
    db.close();
  }
});