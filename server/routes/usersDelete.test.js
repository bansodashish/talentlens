const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const Database = require('better-sqlite3');

const invokeRoute = async (router, method, routePath, request = {}) => {
  const routeLayer = router.stack.find(layer => layer.route?.path === routePath && layer.route.methods[method]);
  if (!routeLayer) throw new Error(`Route ${method.toUpperCase()} ${routePath} not found`);
  const stack = routeLayer.route.stack;
  const response = {
    statusCode: 200,
    body: undefined,
    status(code) { this.statusCode = code; return this; },
    json(value) { this.body = value; return this; },
  };
  const req = { params: {}, body: {}, query: {}, user: null, ...request };

  for (let i = 0; i < stack.length; i++) {
    const layer = stack[i];
    const isLast = i === stack.length - 1;
    if (isLast) {
      await layer.handle(req, response);
      break;
    }

    let nextCalled = false;
    await new Promise((resolve, reject) => {
      try {
        const done = (err) => {
          if (err) return reject(err);
          nextCalled = true;
          resolve();
        };
        const maybePromise = layer.handle(req, response, done);
        if (maybePromise && typeof maybePromise.then === 'function') {
          maybePromise.then(() => {
            if (!nextCalled) resolve();
          }).catch(reject);
        } else if (!nextCalled) {
          resolve();
        }
      } catch (err) {
        reject(err);
      }
    });

    if (!nextCalled) break;
  }

  return response;
};

test('DELETE /api/users/:id hard-deletes user with related rows', async () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, email TEXT, role TEXT);
    CREATE TABLE jobs (id INTEGER PRIMARY KEY, created_by INTEGER, FOREIGN KEY (created_by) REFERENCES users(id));
    CREATE TABLE candidates (id INTEGER PRIMARY KEY, created_by INTEGER, search_id INTEGER, FOREIGN KEY (created_by) REFERENCES users(id));
    CREATE TABLE applications (id INTEGER PRIMARY KEY, job_id INTEGER, candidate_id INTEGER, FOREIGN KEY (job_id) REFERENCES jobs(id), FOREIGN KEY (candidate_id) REFERENCES candidates(id));
    CREATE TABLE cv_matches (id INTEGER PRIMARY KEY, created_by INTEGER, candidate_id INTEGER, job_id INTEGER, FOREIGN KEY (created_by) REFERENCES users(id), FOREIGN KEY (candidate_id) REFERENCES candidates(id), FOREIGN KEY (job_id) REFERENCES jobs(id));
    CREATE TABLE scraper_sessions (id INTEGER PRIMARY KEY, created_by INTEGER, FOREIGN KEY (created_by) REFERENCES users(id));
    CREATE TABLE activities (id INTEGER PRIMARY KEY, user_id INTEGER, FOREIGN KEY (user_id) REFERENCES users(id));
    CREATE TABLE searches (id INTEGER PRIMARY KEY, created_by INTEGER, FOREIGN KEY (created_by) REFERENCES users(id));
    CREATE TABLE screenings (id INTEGER PRIMARY KEY, created_by INTEGER, candidate_id INTEGER, FOREIGN KEY (created_by) REFERENCES users(id), FOREIGN KEY (candidate_id) REFERENCES candidates(id));
    CREATE TABLE password_resets (id INTEGER PRIMARY KEY, user_id INTEGER, FOREIGN KEY (user_id) REFERENCES users(id));
    CREATE TABLE email_verifications (id INTEGER PRIMARY KEY, user_id INTEGER, FOREIGN KEY (user_id) REFERENCES users(id));
    CREATE TABLE upgrade_requests (id INTEGER PRIMARY KEY, user_id INTEGER, FOREIGN KEY (user_id) REFERENCES users(id));
    CREATE TABLE recruitment_tasks (id INTEGER PRIMARY KEY, created_by INTEGER, FOREIGN KEY (created_by) REFERENCES users(id));

    INSERT INTO users (id, name, email, role) VALUES (1, 'Admin', 'admin@example.com', 'admin');
    INSERT INTO users (id, name, email, role) VALUES (2, 'Recruiter', 'recruiter@example.com', 'recruiter');
    INSERT INTO users (id, name, email, role) VALUES (3, 'Other', 'other@example.com', 'recruiter');

    INSERT INTO jobs (id, created_by) VALUES (10, 2);
    INSERT INTO candidates (id, created_by) VALUES (20, 2);
    INSERT INTO applications (id, job_id, candidate_id) VALUES (30, 10, 20);
    INSERT INTO cv_matches (id, created_by, candidate_id, job_id) VALUES (40, 2, 20, 10);
    INSERT INTO scraper_sessions (id, created_by) VALUES (50, 2);
    INSERT INTO activities (id, user_id) VALUES (60, 2);
    INSERT INTO searches (id, created_by) VALUES (70, 2);
    INSERT INTO screenings (id, created_by, candidate_id) VALUES (80, 2, 20);
    INSERT INTO password_resets (id, user_id) VALUES (90, 2);
    INSERT INTO email_verifications (id, user_id) VALUES (100, 2);
    INSERT INTO upgrade_requests (id, user_id) VALUES (110, 2);
    INSERT INTO recruitment_tasks (id, created_by) VALUES (120, 2);

    INSERT INTO activities (id, user_id) VALUES (61, 3);
  `);

  const originalLoad = Module._load;
  let router;
  try {
    Module._load = function (request, parent, ...args) {
      if (request === '../db' && parent.filename.endsWith('/routes/users.js')) return db;
      if (request === '../middleware/auth' && parent.filename.endsWith('/routes/users.js')) {
        return { authMiddleware: (req, res, next) => next() };
      }
      return originalLoad.call(this, request, parent, ...args);
    };
    delete require.cache[require.resolve('./users')];
    router = require('./users');
  } finally {
    Module._load = originalLoad;
  }

  const response = await invokeRoute(router, 'delete', '/:id', {
    user: { id: 1, role: 'admin' },
    params: { id: '2' },
  });

  assert.equal(response.statusCode, 200);
  assert.deepEqual(response.body, { success: true, deletedUserId: 2 });

  const count = (table, column, value) => db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${column} = ?`).get(value).n;
  assert.equal(count('users', 'id', 2), 0);
  assert.equal(count('jobs', 'created_by', 2), 0);
  assert.equal(count('candidates', 'created_by', 2), 0);
  assert.equal(count('scraper_sessions', 'created_by', 2), 0);
  assert.equal(count('activities', 'user_id', 2), 0);
  assert.equal(count('searches', 'created_by', 2), 0);
  assert.equal(count('screenings', 'created_by', 2), 0);
  assert.equal(count('password_resets', 'user_id', 2), 0);
  assert.equal(count('email_verifications', 'user_id', 2), 0);
  assert.equal(count('upgrade_requests', 'user_id', 2), 0);
  assert.equal(count('recruitment_tasks', 'created_by', 2), 0);

  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM applications').get().n, 0);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM cv_matches').get().n, 0);
  assert.equal(count('activities', 'user_id', 3), 1);

  db.close();
});

test('DELETE /api/users/:id rejects self-delete, non-admin, and unknown user', async () => {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(`
    CREATE TABLE users (id INTEGER PRIMARY KEY, name TEXT, email TEXT, role TEXT);
    INSERT INTO users (id, name, email, role) VALUES (1, 'Admin', 'admin@example.com', 'admin');
    INSERT INTO users (id, name, email, role) VALUES (2, 'Recruiter', 'recruiter@example.com', 'recruiter');
  `);

  const originalLoad = Module._load;
  let router;
  try {
    Module._load = function (request, parent, ...args) {
      if (request === '../db' && parent.filename.endsWith('/routes/users.js')) return db;
      if (request === '../middleware/auth' && parent.filename.endsWith('/routes/users.js')) {
        return { authMiddleware: (req, res, next) => next() };
      }
      return originalLoad.call(this, request, parent, ...args);
    };
    delete require.cache[require.resolve('./users')];
    router = require('./users');
  } finally {
    Module._load = originalLoad;
  }

  const selfDelete = await invokeRoute(router, 'delete', '/:id', {
    user: { id: 1, role: 'admin' },
    params: { id: '1' },
  });
  assert.equal(selfDelete.statusCode, 400);
  assert.match(selfDelete.body.error, /cannot delete your own account/i);

  const forbidden = await invokeRoute(router, 'delete', '/:id', {
    user: { id: 2, role: 'recruiter' },
    params: { id: '1' },
  });
  assert.equal(forbidden.statusCode, 403);
  assert.match(forbidden.body.error, /admin access required/i);

  const missing = await invokeRoute(router, 'delete', '/:id', {
    user: { id: 1, role: 'admin' },
    params: { id: '999' },
  });
  assert.equal(missing.statusCode, 404);
  assert.match(missing.body.error, /user not found/i);

  db.close();
});
