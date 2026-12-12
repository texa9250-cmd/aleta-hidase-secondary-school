const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

test('funding managers can manage funding but no other admin areas', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aleta-funding-role-'));
  const databasePath = path.join(directory, 'school.sqlite');
  const secret = 'funding-manager-role-test-secret';
  const port = 41000 + Math.floor(Math.random() * 10000);
  const database = new DatabaseSync(databasePath);
  database.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      full_name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin','publisher','contributor','image-uploader')),
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE announcements (
      id INTEGER PRIMARY KEY,
      title TEXT NOT NULL,
      body TEXT NOT NULL,
      category TEXT NOT NULL,
      date TEXT NOT NULL,
      pinned INTEGER NOT NULL DEFAULT 0,
      published INTEGER NOT NULL DEFAULT 1,
      author_id INTEGER REFERENCES users(id) ON DELETE SET NULL
    );
    INSERT INTO users (username,password_hash,full_name,role)
      VALUES ('image-uploader','unused','Existing Uploader','image-uploader');
    INSERT INTO announcements (title,body,category,date,author_id)
      VALUES ('Keep this','Existing post','General','2026-01-01',1);
  `);
  database.close();

  const child = spawn(process.execPath, ['server.js'], {
    cwd: path.join(__dirname, '..'),
    env: {
      ...process.env,
      PORT: String(port),
      JWT_SECRET: secret,
      DB_FILE: databasePath,
      UPLOAD_DIR: path.join(directory, 'uploads')
    },
    stdio: 'ignore'
  });
  t.after(async () => {
    if (child.exitCode === null) child.kill('SIGTERM');
    await new Promise(resolve => {
      if (child.exitCode !== null) return resolve();
      child.once('exit', resolve);
    });
    fs.rmSync(directory, { recursive: true, force: true });
  });

  const base = `http://127.0.0.1:${port}`;
  let ready = false;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) assert.fail(`server exited early with ${child.exitCode}`);
    try {
      await fetch(base);
      ready = true;
      break;
    } catch {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  assert.ok(ready, 'server should start');

  const db = new DatabaseSync(databasePath);
  const existing = db.prepare('SELECT username,role FROM users WHERE id=1').get();
  assert.equal(existing.username, 'image-uploader');
  assert.equal(existing.role, 'image-uploader');
  assert.equal(db.prepare('SELECT title FROM announcements WHERE id=1').get().title, 'Keep this');
  const user = db.prepare('INSERT INTO users (username,password_hash,full_name,role) VALUES (?,?,?,?)')
    .run('funding-manager', bcrypt.hashSync('long-test-password', 10), 'Funding Manager', 'funding-manager');
  db.close();
  const authorization = { Authorization: `Bearer ${jwt.sign({ id: Number(user.lastInsertRowid) }, secret, { expiresIn: '1h' })}` };

  const me = await fetch(`${base}/api/me`, { headers: authorization });
  assert.equal(me.status, 200);
  assert.equal((await me.json()).role, 'funding-manager');

  for (const endpoint of ['projects', 'accounts', 'info', 'donations', 'updates']) {
    const response = await fetch(`${base}/api/admin/funding/${endpoint}`, { headers: authorization });
    assert.equal(response.status, 200, `${endpoint} should be available to funding managers`);
  }

  const project = await fetch(`${base}/api/admin/funding/projects`, {
    method: 'POST',
    headers: { ...authorization, 'Content-Type': 'application/json' },
    body: JSON.stringify({ title: 'New library', goal: 25000 })
  });
  assert.equal(project.status, 201);

  for (const endpoint of ['/api/admin/users', '/api/admin/announcements', '/api/admin/media']) {
    const response = await fetch(`${base}${endpoint}`, { headers: authorization });
    assert.equal(response.status, 403, `${endpoint} should be blocked for funding managers`);
  }
});
