const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

test('image uploader accounts are restricted to image uploads', async t => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'aleta-image-role-'));
  const databasePath = path.join(directory, 'school.sqlite');
  const secret = 'image-uploader-role-test-secret';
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
      author_id INTEGER REFERENCES users(id) ON DELETE SET NULL
    );
    INSERT INTO users (username,password_hash,full_name,role)
      VALUES ('legacy-admin','unused','Legacy Admin','admin');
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
  const user = db.prepare('INSERT INTO users (username,password_hash,full_name,role) VALUES (?,?,?,?)')
    .run('image-uploader', bcrypt.hashSync('long-test-password', 10), 'Image Uploader', 'image-uploader');
  assert.equal(db.prepare('SELECT title FROM announcements WHERE id=1').get().title, 'Keep this');
  db.close();
  const authorization = { Authorization: `Bearer ${jwt.sign({ id: Number(user.lastInsertRowid) }, secret, { expiresIn: '1h' })}` };

  const me = await fetch(`${base}/api/me`, { headers: authorization });
  assert.equal(me.status, 200);
  assert.equal((await me.json()).role, 'image-uploader');

  const blockedAdmin = await fetch(`${base}/api/admin/users`, { headers: authorization });
  assert.equal(blockedAdmin.status, 403);
  const blockedLibrary = await fetch(`${base}/api/admin/media`, { headers: authorization });
  assert.equal(blockedLibrary.status, 403);

  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jO7sAAAAASUVORK5CYII=', 'base64');
  const uploaded = await fetch(`${base}/api/admin/content-assets`, {
    method: 'POST',
    headers: {
      ...authorization,
      'Content-Type': 'image/png',
      'X-Target-Type': 'hero-slider',
      'X-Target-Key': 'hero-1',
      'X-File-Name': 'test.png'
    },
    body: png
  });
  assert.equal(uploaded.status, 201);

  const pdf = await fetch(`${base}/api/admin/content-assets`, {
    method: 'POST',
    headers: {
      ...authorization,
      'Content-Type': 'application/pdf',
      'X-Target-Type': 'hero-slider',
      'X-Target-Key': 'hero-2'
    },
    body: Buffer.from('%PDF-test')
  });
  assert.equal(pdf.status, 400);

  const blockedDelete = await fetch(`${base}/api/admin/content-assets/1`, {
    method: 'DELETE',
    headers: authorization
  });
  assert.equal(blockedDelete.status, 403);
});
