/*
 * Keeps school.db and uploads/ safe on hosts with a temporary disk (e.g. Render free).
 * Everything is copied to a Neon Postgres database and restored when the server starts.
 * Needs the DATABASE_URL environment variable. Without it, this file does nothing.
 */
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { DatabaseSync } = require('node:sqlite');

const DB_FILE = process.env.DB_FILE || path.join(__dirname, 'school.db');
const UPLOAD_DIR = process.env.UPLOAD_DIR || path.join(__dirname, 'uploads');
const CHECK_EVERY_MS = 15000;
const startedAt = Date.now();

let pool = null;
let watcher = null;        // second, read-only-ish connection used to snapshot the database
let lastVersion = null;
let known = new Map();     // relative file path -> size, for files already stored in Neon
let busy = false;

const rel = p => path.relative(UPLOAD_DIR, p).split(path.sep).join('/');

function listLocalFiles(dir = UPLOAD_DIR, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) listLocalFiles(full, out);
    else out.push(full);
  }
  return out;
}

async function init() {
  const { Pool } = require('pg');
  pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 3, ssl: { rejectUnauthorized: false } });
  await pool.query(`CREATE TABLE IF NOT EXISTS app_snapshot (
    id TEXT PRIMARY KEY, data BYTEA NOT NULL, updated_at TIMESTAMPTZ DEFAULT now())`);
  await pool.query(`CREATE TABLE IF NOT EXISTS app_files (
    path TEXT PRIMARY KEY, data BYTEA NOT NULL, size INTEGER NOT NULL, updated_at TIMESTAMPTZ DEFAULT now())`);
}

/* Run BEFORE server.js is loaded. Returns when local disk matches Neon. */
async function restore() {
  if (!process.env.DATABASE_URL) {
    console.log('ℹ️  persist: DATABASE_URL not set, data is NOT being backed up.');
    return;
  }
  await init(); // if this throws, start.js stops the server so we never overwrite good data with old data

  // 1) database
  const snap = await pool.query(`SELECT data FROM app_snapshot WHERE id = 'school.db'`);
  if (snap.rows.length) {
    const buf = zlib.gunzipSync(snap.rows[0].data);
    for (const ext of ['', '-wal', '-shm']) fs.rmSync(DB_FILE + ext, { force: true });
    fs.writeFileSync(DB_FILE, buf);
    console.log(`✅ persist: restored database from Neon (${buf.length} bytes)`);
  } else {
    console.log('ℹ️  persist: Neon is empty, the database that came with the code will be saved as the starting copy.');
  }

  // 2) uploaded files
  const stored = await pool.query(`SELECT path, size FROM app_files`);
  known = new Map(stored.rows.map(r => [r.path, r.size]));
  let restored = 0;
  for (const r of stored.rows) {
    const target = path.join(UPLOAD_DIR, r.path);
    if (!path.resolve(target).startsWith(path.resolve(UPLOAD_DIR) + path.sep)) continue; // safety
    if (fs.existsSync(target) && fs.statSync(target).size === r.size) continue;
    const f = await pool.query(`SELECT data FROM app_files WHERE path = $1`, [r.path]);
    if (!f.rows.length) continue;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, f.rows[0].data);
    restored++;
  }
  console.log(`✅ persist: ${restored} file(s) restored, ${known.size} file(s) stored in Neon`);
}

async function saveDatabase(force) {
  if (!fs.existsSync(DB_FILE)) return;
  if (!watcher) watcher = new DatabaseSync(DB_FILE);
  const version = watcher.prepare('PRAGMA data_version').get().data_version;
  if (!force && version === lastVersion) return;
  const tmp = path.join(require('os').tmpdir(), `school-snap-${process.pid}.db`);
  fs.rmSync(tmp, { force: true });
  watcher.exec(`VACUUM INTO '${tmp.replace(/'/g, "''")}'`);
  const data = zlib.gzipSync(fs.readFileSync(tmp));
  fs.rmSync(tmp, { force: true });
  await pool.query(
    `INSERT INTO app_snapshot (id, data, updated_at) VALUES ('school.db', $1, now())
     ON CONFLICT (id) DO UPDATE SET data = EXCLUDED.data, updated_at = now()`, [data]);
  lastVersion = version;
}

async function saveFiles() {
  const local = new Map();
  for (const full of listLocalFiles()) local.set(rel(full), full);

  for (const [p, full] of local) {
    const size = fs.statSync(full).size;
    // Upload if Neon doesn't have it yet, or it changed. Files that came with the code are
    // uploaded once (first run); afterwards only new/changed ones are.
    if (known.get(p) === size) continue;
    await pool.query(
      `INSERT INTO app_files (path, data, size, updated_at) VALUES ($1, $2, $3, now())
       ON CONFLICT (path) DO UPDATE SET data = EXCLUDED.data, size = EXCLUDED.size, updated_at = now()`,
      [p, fs.readFileSync(full), size]);
    known.set(p, size);
  }
  // Files the admin deleted: remove them from Neon too
  for (const p of [...known.keys()]) {
    if (!local.has(p)) {
      await pool.query(`DELETE FROM app_files WHERE path = $1`, [p]);
      known.delete(p);
    }
  }
}

async function saveAll(force) {
  if (!pool || busy) return;
  busy = true;
  try {
    await saveDatabase(force);
    await saveFiles();
  } catch (e) {
    console.error('❌ persist: save failed:', e.message);
  } finally {
    busy = false;
  }
}

/* Run AFTER server.js is loaded. */
function startSaving() {
  if (!pool) return;
  setInterval(() => saveAll(false), CHECK_EVERY_MS).unref();
  setTimeout(() => saveAll(true), 5000).unref(); // first copy soon after start
  const bye = async sig => {
    console.log(`persist: ${sig} received, saving a final copy...`);
    busy = false;
    await saveAll(true);
    process.exit(0);
  };
  process.on('SIGTERM', () => bye('SIGTERM'));
  process.on('SIGINT', () => bye('SIGINT'));
  console.log(`✅ persist: saving changes to Neon every ${CHECK_EVERY_MS / 1000}s`);
}

module.exports = { restore, startSaving, saveAll };
