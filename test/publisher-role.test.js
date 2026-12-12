const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

test('publishers can manage their posts and create events only', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aleta-publisher-role-'));
  const databasePath = path.join(directory, 'school.sqlite');
  const secret = 'publisher-role-test-secret';
  const port = 41000 + Math.floor(Math.random() * 10000);
  const database = new DatabaseSync(databasePath);
  database.exec(`
    CREATE TABLE users (
      id INTEGER PRIMARY KEY,
      username TEXT UNIQUE NOT NULL,
      password_hash TEXT NOT NULL,
      full_name TEXT NOT NULL,
      role TEXT NOT NULL CHECK (role IN ('admin','publisher','contributor')),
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
      author_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    );
    INSERT INTO users (username,password_hash,full_name,role)
      VALUES ('seed-admin','unused','Seed Admin','admin');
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
    stdio: ['ignore', 'ignore', 'pipe']
  });
  let serverError = '';
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', chunk => { serverError += chunk; });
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
    if (child.exitCode !== null) assert.fail(`server exited early with ${child.exitCode}: ${serverError}`);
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
  const user = db.prepare('INSERT INTO users (username,password_hash,full_name,role) VALUES (?,?,?,?)')
    .run('publisher', bcrypt.hashSync('long-test-password', 10), 'Publisher', 'publisher');
  db.close();
  const authorization = {
    Authorization: `Bearer ${jwt.sign({ id: Number(user.lastInsertRowid) }, secret, { expiresIn: '1h' })}`,
    'Content-Type': 'application/json'
  };
  const send = (method, endpoint, body) => fetch(`${base}${endpoint}`, {
    method,
    headers: authorization,
    ...(body ? { body: JSON.stringify(body) } : {})
  });
  assert.equal((await (await send('GET', '/api/me')).json()).role, 'publisher');

  const announcement = await send('POST', '/api/admin/announcements', {
    title: 'School announcement', body: 'A school update.', category: 'General', date: '2030-01-01'
  });
  assert.equal(announcement.status, 201);
  const announcementId = (await announcement.json()).id;
  assert.equal((await send('PUT', `/api/admin/announcements/${announcementId}`, {
    title: 'Updated announcement', body: 'Updated details.', category: 'General', date: '2030-01-01'
  })).status, 200);

  const news = await send('POST', '/api/portal/admin/news', {
    title: 'Exam schedule', body: 'Exam dates are available.', tag: 'Exam date', date: '2030-01-01'
  });
  assert.equal(news.status, 201);
  const newsId = (await news.json()).id;
  assert.equal((await send('PUT', `/api/portal/admin/news/${newsId}`, {
    title: 'Updated exam schedule', body: 'Updated dates.', tag: 'Exam date', date: '2030-01-01'
  })).status, 200);

  const event = await send('POST', '/api/admin/home-events', {
    title: 'School event', event_date: '2030-01-15', location: 'School', description: 'Details'
  });
  assert.equal(event.status, 201);
  const eventId = (await event.json()).id;
  assert.equal((await send('GET', '/api/admin/home-events')).status, 200);
  assert.equal((await send('PUT', `/api/admin/home-events/${eventId}`, {
    title: 'Changed event', event_date: '2030-01-15'
  })).status, 403);
  assert.equal((await send('DELETE', `/api/admin/home-events/${eventId}`)).status, 403);

  for (const endpoint of ['/api/admin/users', '/api/admin/funding/projects', '/api/portal/admin/resources', '/api/portal/admin/stories']) {
    const response = await send('GET', endpoint);
    assert.equal(response.status, 403, `${endpoint} should be blocked for publishers`);
  }
});
