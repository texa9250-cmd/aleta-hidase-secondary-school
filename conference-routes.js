/* School conference API: LiveKit SFU voice/video tokens, chat and Q&A.
   In server.js:  app.use('/api/conference', require('./conference-routes'));
   In .env for live voice/video:
     LIVEKIT_URL=wss://your-project.livekit.cloud
     LIVEKIT_API_KEY=...
     LIVEKIT_API_SECRET=...
     CONFERENCE_ROOM=aleta-hidase-school-conference   (optional)
   Teacher codes come from the Admin page teachers (discuss_teachers) or TEACHER_* env values. */
const express = require('express');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const db = new DatabaseSync(process.env.DB_FILE || path.join(__dirname, 'school.db'));
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');
db.exec(`
CREATE TABLE IF NOT EXISTS conference_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('chat','question','answer')),
  parent_id INTEGER REFERENCES conference_messages(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT 'Guest',
  role TEXT NOT NULL DEFAULT 'student',
  body TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_conference_messages_parent ON conference_messages(parent_id);
CREATE INDEX IF NOT EXISTS idx_conference_messages_created ON conference_messages(created_at);`);

const MAX_PARTICIPANTS = 50;
const TOKEN_TTL_SECONDS = 8 * 60 * 60;
const MESSAGE_TTL_MS = 24 * 60 * 60 * 1000;

const rawLiveKitUrl = String(process.env.LIVEKIT_URL || '').trim();
const LIVEKIT_URL = /^(wss?|https?):\/\//i.test(rawLiveKitUrl)
  ? rawLiveKitUrl.replace(/^http/i, 'ws').replace(/\/+$/, '')
  : '';
const LIVEKIT_KEY = String(process.env.LIVEKIT_API_KEY || '').trim();
const LIVEKIT_SECRET = String(process.env.LIVEKIT_API_SECRET || '').trim();
const LIVEKIT_READY = Boolean(LIVEKIT_URL && LIVEKIT_KEY && LIVEKIT_SECRET);
const ROOM = String(process.env.CONFERENCE_ROOM || 'aleta-hidase-school-conference')
  .replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'aleta-hidase-school-conference';

const clean = (v, max) => String(v ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
const cleanBody = (v, max) => String(v ?? '').replace(/\u0000/g, '')
  .replace(/[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '').replace(/\r\n?/g, '\n').trim().slice(0, max);
const bad = (res, error, errorAm, status = 400) => res.status(status).json({ error, errorAm });
const MESSAGES = {
  teacherMissing: ['Enter the teacher code.', 'የመምህር ኮድ ያስገቡ።'],
  teacherBad: ['Teacher code is not correct.', 'የመምህር ኮዱ ትክክል አይደለም።'],
  teacherLimited: ['Too many tries. Please wait a few minutes.', 'ብዙ ሙከራዎች። እባክዎ ጥቂት ደቂቃዎች ይጠብቁ።'],
  noName: ['Please enter your name.', 'እባክዎ ስምዎን ያስገቡ።'],
  noText: ['Write a message first.', 'መጀመሪያ መልእክት ይጻፉ።'],
  noQuestion: ['That question was not found.', 'ያ ጥያቄ አልተገኘም።'],
  slowed: ['Please wait a moment before sending again.', 'እባክዎ እንደገና ከመላክዎ በፊት ጥቂት ይጠብቁ።'],
  notSetUp: ['Conference voice and video is not set up yet. Ask the school administrator to add the LiveKit settings.',
    'የኮንፈረንስ ድምፅና ቪዲዮ ገና አልተዋቀረም። የትምህርት ቤቱ አስተዳዳሪ የLiveKit ቅንብሮችን እንዲያክል ይጠይቁ።']
};

function teacherError(res, state) {
  if (state === 'missing') return bad(res, MESSAGES.teacherMissing[0], MESSAGES.teacherMissing[1], 400);
  if (state === 'limited') return bad(res, MESSAGES.teacherLimited[0], MESSAGES.teacherLimited[1], 429);
  return bad(res, MESSAGES.teacherBad[0], MESSAGES.teacherBad[1], 401);
}

/* ---------- teacher codes: TEACHER_* env values + teachers added in Admin ---------- */
const sha = s => crypto.createHash('sha256').update(String(s)).digest();
const teacherFails = new Map();
function teacherCodeValid(code) {
  for (const [key, value] of Object.entries(process.env)) {
    if (!/^TEACHER_[A-Z0-9_]+$/.test(key)) continue;
    const expected = String(value || '').trim();
    if (!expected) continue;
    if (crypto.timingSafeEqual(sha(code), sha(expected))) return true;
  }
  let rows = [];
  try { rows = db.prepare('SELECT hash FROM discuss_teachers ORDER BY id').all(); } catch (e) { rows = []; }
  for (const row of rows) {
    const [saltHex, hashHex, ...extra] = String(row.hash || '').split(':');
    if (extra.length || !/^[a-f0-9]{32}$/i.test(saltHex || '') || !/^[a-f0-9]{64}$/i.test(hashHex || '')) continue;
    const expected = Buffer.from(hashHex, 'hex');
    const actual = crypto.scryptSync(code, Buffer.from(saltHex, 'hex'), expected.length);
    if (crypto.timingSafeEqual(actual, expected)) return true;
  }
  return false;
}
function checkTeacher(req, rawCode) {
  const code = String(rawCode ?? '').trim().slice(0, 100);
  if (!code) return 'missing';
  const now = Date.now();
  const failure = teacherFails.get(req.ip);
  if (failure && failure.until > now && failure.count >= 10) return 'limited';
  if (teacherCodeValid(code)) { teacherFails.delete(req.ip); return 'ok'; }
  const current = failure && failure.until > now ? failure : { count: 0, until: now + 15 * 60 * 1000 };
  current.count += 1;
  teacherFails.set(req.ip, current);
  return current.count >= 10 ? 'limited' : 'bad';
}

/* ---------- LiveKit token (HS256 JWT) ---------- */
const b64url = buf => Buffer.from(buf).toString('base64').replace(/=+$/g, '').replace(/\+/g, '-').replace(/\//g, '_');
function makeLiveKitToken({ identity, name, role }) {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'HS256', typ: 'JWT' };
  const payload = {
    iss: LIVEKIT_KEY,
    sub: identity,
    name,
    metadata: JSON.stringify({ role, hand: false }),
    nbf: now - 5,
    exp: now + TOKEN_TTL_SECONDS,
    video: { roomJoin: true, room: ROOM, canPublish: true, canSubscribe: true, canPublishData: true, canUpdateOwnMetadata: true }
  };
  const h = b64url(JSON.stringify(header));
  const p = b64url(JSON.stringify(payload));
  const sig = b64url(crypto.createHmac('sha256', LIVEKIT_SECRET).update(h + '.' + p).digest());
  return h + '.' + p + '.' + sig;
}

/* ---------- chat + Q&A storage (kept for 24 hours) ---------- */
let lastPrune = 0;
function pruneOldMessages() {
  if (Date.now() - lastPrune < 10 * 60 * 1000) return;
  lastPrune = Date.now();
  try {
    db.prepare('DELETE FROM conference_messages WHERE created_at < ?')
      .run(new Date(Date.now() - MESSAGE_TTL_MS).toISOString());
  } catch (e) { console.warn('conference message cleanup failed:', e.message); }
}
const rowOut = r => ({ id: r.id, kind: r.kind, parentId: r.parent_id, name: r.name, role: r.role, body: r.body, createdAt: r.created_at });
const postHits = new Map();
function tooManyPosts(ip) {
  const now = Date.now();
  const list = (postHits.get(ip) || []).filter(t => now - t < 60000);
  list.push(now);
  postHits.set(ip, list);
  return list.length > 20;
}

const router = express.Router();
router.use(express.json({ limit: '8kb' }));

router.get('/status', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.json({ configured: LIVEKIT_READY, room: ROOM, maxParticipants: MAX_PARTICIPANTS });
});

router.post('/teacher/check', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const state = checkTeacher(req, req.body && req.body.teacherCode);
  if (state === 'ok') return res.json({ ok: true });
  return teacherError(res, state);
});

router.post('/token', (req, res) => {
  res.set('Cache-Control', 'no-store');
  if (!LIVEKIT_READY) return bad(res, MESSAGES.notSetUp[0], MESSAGES.notSetUp[1], 503);
  const name = clean(req.body && req.body.name, 40);
  if (!name) return bad(res, MESSAGES.noName[0], MESSAGES.noName[1], 400);
  const wantsTeacher = req.body && req.body.role === 'teacher';
  let role = 'student';
  if (wantsTeacher) {
    const state = checkTeacher(req, req.body.teacherCode);
    if (state !== 'ok') return teacherError(res, state);
    role = 'teacher';
  }
  const identity = role + '_' + crypto.randomBytes(5).toString('hex');
  const token = makeLiveKitToken({ identity, name, role });
  res.json({ token, url: LIVEKIT_URL, room: ROOM, identity, name, role, ttlSeconds: TOKEN_TTL_SECONDS });
});

function initialMessages() {
  const rows = db.prepare('SELECT * FROM (SELECT * FROM conference_messages ORDER BY id DESC LIMIT 1000) ORDER BY id ASC').all();
  const seen = new Set(rows.map(r => r.id));
  const missing = [...new Set(rows.filter(r => r.kind === 'answer' && r.parent_id && !seen.has(r.parent_id)).map(r => r.parent_id))];
  for (let i = 0; i < missing.length; i += 400) {
    const chunk = missing.slice(i, i + 400);
    const parents = db.prepare(`SELECT * FROM conference_messages WHERE id IN (${chunk.map(() => '?').join(',')})`).all(...chunk);
    for (const p of parents) if (!seen.has(p.id)) { rows.push(p); seen.add(p.id); }
  }
  rows.sort((a, b) => a.id - b.id);
  return rows;
}

router.get('/messages', (req, res) => {
  pruneOldMessages();
  const after = Number(req.query.after);
  let rows;
  if (Number.isFinite(after) && after > 0) {
    rows = db.prepare('SELECT * FROM conference_messages WHERE id > ? ORDER BY id ASC LIMIT 300').all(Math.floor(after));
  } else {
    rows = initialMessages();
  }
  res.set('Cache-Control', 'no-store');
  res.json({ messages: rows.map(rowOut), serverTime: new Date().toISOString() });
});

router.post('/messages', (req, res) => {
  pruneOldMessages();
  if (tooManyPosts(req.ip)) return bad(res, MESSAGES.slowed[0], MESSAGES.slowed[1], 429);
  const b = req.body || {};
  const name = clean(b.name, 40);
  const kind = ['chat', 'question', 'answer'].includes(b.kind) ? b.kind : 'chat';
  const body = cleanBody(b.body, 500);
  if (!body) return bad(res, MESSAGES.noText[0], MESSAGES.noText[1], 400);
  let role = 'student';
  if (b.role === 'teacher' || String(b.teacherCode || '').trim()) {
    const state = checkTeacher(req, b.teacherCode);
    if (state !== 'ok') return teacherError(res, state);
    role = 'teacher';
  }
  let parentId = null;
  if (kind === 'answer') {
    parentId = Number(b.parentId);
    if (!Number.isInteger(parentId) || parentId <= 0) return bad(res, MESSAGES.noQuestion[0], MESSAGES.noQuestion[1], 404);
    let parent = null;
    try { parent = db.prepare("SELECT id FROM conference_messages WHERE id = ? AND kind = 'question'").get(parentId); } catch (e) { parent = null; }
    if (!parent) return bad(res, MESSAGES.noQuestion[0], MESSAGES.noQuestion[1], 404);
  }
  const now = new Date().toISOString();
  const displayName = name || (role === 'teacher' ? 'Teacher' : 'Student');
  const info = db.prepare('INSERT INTO conference_messages(kind, parent_id, name, role, body, created_at) VALUES (?,?,?,?,?,?)')
    .run(kind, parentId, displayName, role, body, now);
  const row = db.prepare('SELECT * FROM conference_messages WHERE id = ?').get(Number(info.lastInsertRowid));
  res.status(201).json({ message: rowOut(row) });
});

router.use((err, req, res, next) => {
  console.error('[conference]', err);
  if (err && err.type === 'entity.too.large') return bad(res, 'Message is too long.', 'መልእክቱ በጣም ረጅም ነው።', 413);
  res.status(500).json({ error: 'Server error. Please try again.', errorAm: 'የሰርቨር ስህተት። እባክዎ እንደገና ይሞክሩ።' });
});

module.exports = router;
