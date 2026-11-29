const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const Database = require('better-sqlite3');

test('screening candidate migration is repeatable and leaves old records unlinked', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'screening-migration-'));
  const databasePath = path.join(directory, 'test.db');
  const env = { ...process.env, DB_PATH: databasePath, UPLOADS_DIR: path.join(directory, 'uploads'), ADMIN_EMAIL: 'migration-test@example.invalid', ADMIN_PASSWORD: 'temporary-test-password' };
  const initialize = () => {
    const result = spawnSync(process.execPath, ['-e', "require('./server/db').close()"], { cwd: path.resolve(__dirname, '..'), env, encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
    assert.doesNotMatch(result.stderr, /\[migration\] failed/);
  };
  try {
    initialize();
    const db = new Database(databasePath);
    const user = db.prepare('SELECT id FROM users WHERE email = ?').get(env.ADMIN_EMAIL);
    db.prepare("INSERT INTO screenings (file_name, candidate_name, created_by) VALUES ('Jane.pdf', 'Jane', ?)").run(user.id);
    db.close();
    initialize();
    const migrated = new Database(databasePath);
    try {
      assert.equal(migrated.prepare('SELECT candidate_id FROM screenings').get().candidate_id, null);
      const fk = migrated.pragma('foreign_key_list(screenings)').find(row => row.from === 'candidate_id');
      assert.equal(fk.table, 'candidates');
      assert.equal(fk.on_delete, 'SET NULL');
    } finally {
      migrated.close();
    }
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});