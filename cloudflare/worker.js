// microedu.com — Cloudflare Worker (single file)
// Same REST API contract as server/server.js (Node), backed by a D1 database
// (binding: env.DB). Static frontend is served from the ASSETS binding
// (the ./public directory, configured in wrangler.toml).
//
// Passwords: Web Crypto PBKDF2 (SHA-256, per-user salt) — node:crypto/scrypt
// is not available in Workers. Stored format: "<saltHex>:<hashHex>".
// Tokens and GIDs: crypto.getRandomValues.

/* One plan list for every member — there are no roles anymore. Prices keep
   the earlier price points (Basic 200, Plus 300, Teacher Plus 500 / month). */
const PLANS = { 'Basic': 0, 'Plus': 300, 'Teacher Plus': 500 };

/* ---------- database schema (embedded copy of cloudflare/schema-d1.sql) ----------
   Lets the Worker initialise its own D1 database (see /api/init-db and the
   lazy auto-init in fetch), so deployment does not depend on pasting SQL
   into the D1 Console. All statements are IF NOT EXISTS — idempotent. */

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS registered_people (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  role TEXT NOT NULL CHECK (role IN ('Teacher','Student','Other')),
  name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  phone TEXT, mobile TEXT,
  password_hash TEXT NOT NULL,
  picture TEXT,
  photo_data TEXT,
  photo_mode TEXT DEFAULT 'personal',
  group_name TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_people_role ON registered_people(role);
CREATE INDEX IF NOT EXISTS idx_people_email ON registered_people(email);
CREATE TABLE IF NOT EXISTS cv_details (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id INTEGER NOT NULL UNIQUE REFERENCES registered_people(id) ON DELETE CASCADE,
  education TEXT NOT NULL, university TEXT NOT NULL,
  profession TEXT NOT NULL, position TEXT,
  experience TEXT NOT NULL, speciality TEXT NOT NULL,
  subjects TEXT NOT NULL, level TEXT NOT NULL,
  address TEXT NOT NULL, available_time TEXT,
  rate_bdt_per_hour REAL NOT NULL DEFAULT 500,
  pricing_type TEXT DEFAULT 'hourly',
  expertise_time TEXT,
  teacher_ready INTEGER DEFAULT 0,
  accepts_time_exchange INTEGER DEFAULT 0,
  cv_file_name TEXT
);
CREATE INDEX IF NOT EXISTS idx_cv_person ON cv_details(person_id);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  person_id INTEGER NOT NULL REFERENCES registered_people(id) ON DELETE CASCADE,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_sessions_person ON sessions(person_id);
CREATE TABLE IF NOT EXISTS subscriptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id INTEGER NOT NULL REFERENCES registered_people(id) ON DELETE CASCADE,
  plan TEXT NOT NULL,
  months INTEGER NOT NULL CHECK (months IN (1,3,6,12)),
  amount_bdt REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending','Confirm')),
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_subs_person ON subscriptions(person_id);
CREATE TABLE IF NOT EXISTS tuition_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  gid TEXT NOT NULL UNIQUE,
  student_id INTEGER NOT NULL REFERENCES registered_people(id) ON DELETE CASCADE,
  teacher_id INTEGER NOT NULL REFERENCES registered_people(id) ON DELETE CASCADE,
  level TEXT, subject TEXT NOT NULL, chapter TEXT, topic TEXT NOT NULL,
  hours REAL NOT NULL DEFAULT 1,
  rate_bdt_per_hour REAL NOT NULL DEFAULT 500,
  amount_bdt REAL NOT NULL,
  available_time TEXT,
  pay_with TEXT DEFAULT 'money',
  teacher_response TEXT DEFAULT 'Waiting',
  on_hold_until TEXT,
  status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending','Confirm','Ongoing','Done','Cancelled')),
  class_link TEXT,
  class_start TEXT,
  extension_minutes INTEGER DEFAULT 0,
  extension_status TEXT DEFAULT 'None',
  hidden_student INTEGER DEFAULT 0,
  hidden_teacher INTEGER DEFAULT 0,
  stale_warned INTEGER DEFAULT 0,
  auto_released INTEGER DEFAULT 0,
  resolve_reminded1 INTEGER DEFAULT 0,
  resolve_reminded5 INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_req_student ON tuition_requests(student_id);
CREATE INDEX IF NOT EXISTS idx_req_teacher ON tuition_requests(teacher_id);
CREATE INDEX IF NOT EXISTS idx_req_gid ON tuition_requests(gid);
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  gid TEXT NOT NULL,
  person_id INTEGER NOT NULL REFERENCES registered_people(id) ON DELETE CASCADE,
  amount_bdt REAL NOT NULL,
  method TEXT DEFAULT 'bKash',
  status TEXT NOT NULL DEFAULT 'Pending' CHECK (status IN ('Pending','Confirm')),
  escrow_status TEXT DEFAULT 'Awaiting payment',
  trxid TEXT, sender TEXT, verified INTEGER DEFAULT 0, rejected INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pay_gid ON payments(gid);
CREATE INDEX IF NOT EXISTS idx_pay_person ON payments(person_id);
CREATE TABLE IF NOT EXISTS wallet_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id INTEGER NOT NULL REFERENCES registered_people(id) ON DELETE CASCADE,
  gid TEXT, topic TEXT,
  amount_bdt REAL NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('credit','withdraw')),
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_wallet_person ON wallet_entries(person_id);
CREATE TABLE IF NOT EXISTS feedback_evaluation (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id INTEGER NOT NULL REFERENCES registered_people(id) ON DELETE CASCADE,
  gid TEXT, comment TEXT,
  ranking INTEGER CHECK (ranking BETWEEN 1 AND 5),
  complain TEXT,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_fb_person ON feedback_evaluation(person_id);
CREATE INDEX IF NOT EXISTS idx_fb_gid ON feedback_evaluation(gid);
CREATE TABLE IF NOT EXISTS chat_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id INTEGER REFERENCES registered_people(id) ON DELETE SET NULL,
  gid TEXT, sender TEXT, message TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_chat_gid ON chat_messages(gid);
CREATE TABLE IF NOT EXISTS time_entries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id INTEGER NOT NULL REFERENCES registered_people(id) ON DELETE CASCADE,
  gid TEXT, topic TEXT,
  minutes INTEGER NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('earn','spend')),
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_time_person ON time_entries(person_id);
CREATE TABLE IF NOT EXISTS password_resets (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id INTEGER NOT NULL REFERENCES registered_people(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  done INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_pwreset_person ON password_resets(person_id);
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  person_id INTEGER NOT NULL REFERENCES registered_people(id) ON DELETE CASCADE,
  text TEXT NOT NULL,
  gid TEXT,
  is_read INTEGER DEFAULT 0,
  created_at TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_notif_person ON notifications(person_id);
CREATE TABLE IF NOT EXISTS subscribers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  created_at TEXT DEFAULT (datetime('now'))
);
`;

/* Databases (env.DB objects) already known to hold the schema. A WeakSet so
   each distinct database is checked/initialised once per isolate, and a
   replaced database is never mistaken for an initialised one. */
const initializedDbs = new WeakSet();

async function runSchema(db) {
  if (typeof db.exec === 'function') {
    try { await db.exec(SCHEMA_SQL); initializedDbs.add(db); return; }
    catch { /* fall through to statement-by-statement execution */ }
  }
  for (const stmt of SCHEMA_SQL.split(';')) {
    const s = stmt.trim();
    if (s) await db.prepare(s).run();
  }
  initializedDbs.add(db);
}

/* Column additions for databases created before the photo / pricing
   update. Each ALTER is attempted and "duplicate column" errors ignored,
   so this is safe to run on every fresh isolate. */
const MIGRATIONS = [
  'ALTER TABLE registered_people ADD COLUMN photo_data TEXT',
  "ALTER TABLE registered_people ADD COLUMN photo_mode TEXT DEFAULT 'personal'",
  'ALTER TABLE registered_people ADD COLUMN group_name TEXT',
  "ALTER TABLE cv_details ADD COLUMN pricing_type TEXT DEFAULT 'hourly'",
  'ALTER TABLE cv_details ADD COLUMN expertise_time TEXT',
  'ALTER TABLE tuition_requests ADD COLUMN class_start TEXT',
  'ALTER TABLE tuition_requests ADD COLUMN extension_minutes INTEGER DEFAULT 0',
  "ALTER TABLE tuition_requests ADD COLUMN extension_status TEXT DEFAULT 'None'",
  "ALTER TABLE payments ADD COLUMN escrow_status TEXT DEFAULT 'Awaiting payment'",
  'ALTER TABLE cv_details ADD COLUMN teacher_ready INTEGER DEFAULT 0',
  'ALTER TABLE cv_details ADD COLUMN accepts_time_exchange INTEGER DEFAULT 0',
  "ALTER TABLE tuition_requests ADD COLUMN pay_with TEXT DEFAULT 'money'",
  `CREATE TABLE IF NOT EXISTS time_entries (id INTEGER PRIMARY KEY AUTOINCREMENT, person_id INTEGER NOT NULL, gid TEXT, topic TEXT, minutes INTEGER NOT NULL, kind TEXT NOT NULL, created_at TEXT DEFAULT (datetime('now')))`,
  /* Members who registered with a full CV before the two-step model are
     already teachers — mark them ready (idempotent). */
  "UPDATE cv_details SET teacher_ready=1 WHERE teacher_ready=0 AND subjects IS NOT NULL AND subjects<>''",
  `CREATE TABLE IF NOT EXISTS password_resets (id INTEGER PRIMARY KEY AUTOINCREMENT, person_id INTEGER NOT NULL, email TEXT NOT NULL, done INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS notifications (id INTEGER PRIMARY KEY AUTOINCREMENT, person_id INTEGER NOT NULL, text TEXT NOT NULL, gid TEXT, is_read INTEGER DEFAULT 0, created_at TEXT DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS subscribers (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE, created_at TEXT DEFAULT (datetime('now')))`,
  `CREATE TABLE IF NOT EXISTS favourites (person_id INTEGER NOT NULL, teacher_id INTEGER NOT NULL, created_at TEXT DEFAULT (datetime('now')), PRIMARY KEY (person_id, teacher_id))`,
  `CREATE TABLE IF NOT EXISTS class_problems (id INTEGER PRIMARY KEY AUTOINCREMENT, gid TEXT NOT NULL, person_id INTEGER NOT NULL, note TEXT, created_at TEXT DEFAULT (datetime('now')))` ,
  `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)`,
  'ALTER TABLE cv_details ADD COLUMN avail_days TEXT',
  'ALTER TABLE cv_details ADD COLUMN avail_start TEXT',
  'ALTER TABLE cv_details ADD COLUMN avail_end TEXT',
  'ALTER TABLE tuition_requests ADD COLUMN responded_at TEXT',
  "ALTER TABLE tuition_requests ADD COLUMN teacher_response TEXT DEFAULT 'Waiting'",
  'ALTER TABLE tuition_requests ADD COLUMN on_hold_until TEXT',
  'ALTER TABLE payments ADD COLUMN trxid TEXT',
  'ALTER TABLE payments ADD COLUMN sender TEXT',
  'ALTER TABLE payments ADD COLUMN verified INTEGER DEFAULT 0',
  'ALTER TABLE payments ADD COLUMN rejected INTEGER DEFAULT 0',
  /* Classes already past the payment step were accepted under the old
     flow — mark them accepted so they are never stuck (idempotent). */
  "UPDATE tuition_requests SET teacher_response='Accepted' WHERE status IN ('Confirm','Ongoing','Done') AND (teacher_response IS NULL OR teacher_response='Waiting')",
  /* Manual remove-from-dashboard (per-member hide of finished cards) and
     the one-time day-5 warning before a stale pending auto-closes. */
  'ALTER TABLE tuition_requests ADD COLUMN hidden_student INTEGER DEFAULT 0',
  'ALTER TABLE tuition_requests ADD COLUMN hidden_teacher INTEGER DEFAULT 0',
  'ALTER TABLE tuition_requests ADD COLUMN stale_warned INTEGER DEFAULT 0',
  'ALTER TABLE payments ADD COLUMN refund_reason TEXT',
  /* Auto-release: day-1/day-5 reminders, then release on day 7. */
  'ALTER TABLE tuition_requests ADD COLUMN auto_released INTEGER DEFAULT 0',
  'ALTER TABLE tuition_requests ADD COLUMN reminded_10 INTEGER DEFAULT 0',
  'ALTER TABLE tuition_requests ADD COLUMN resolve_reminded1 INTEGER DEFAULT 0',
  'ALTER TABLE tuition_requests ADD COLUMN resolve_reminded5 INTEGER DEFAULT 0',
];

async function runMigrations(db) {
  for (const sql of MIGRATIONS) {
    try { await db.prepare(sql).run(); } catch { /* column already exists */ }
  }
}

/* Lazy auto-init: if registered_people is missing, create all tables, then
   let the request continue normally. */
async function ensureDb(db) {
  if (!db || initializedDbs.has(db)) return;
  const row = await db.prepare(
    "SELECT name FROM sqlite_master WHERE type='table' AND name='registered_people'").first();
  if (!row) await runSchema(db);
  else initializedDbs.add(db);
  await runMigrations(db);
}

/* ---------- helpers ---------- */

function send(obj, code = 200) {
  return new Response(JSON.stringify(obj), {
    status: code,
    headers: { 'Content-Type': 'application/json' },
  });
}

async function body(request) {
  try { return await request.json(); } catch { return {}; }
}

function toHex(buf) {
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function fromHex(hex) {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

function randomHex(bytes) {
  return toHex(crypto.getRandomValues(new Uint8Array(bytes)).buffer);
}

async function hashPw(pw) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' }, key, 256);
  return toHex(salt.buffer) + ':' + toHex(bits);
}

async function verifyPw(pw, stored) {
  try {
    const [saltHex, hashHex] = String(stored).split(':');
    const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pw), 'PBKDF2', false, ['deriveBits']);
    const bits = await crypto.subtle.deriveBits(
      { name: 'PBKDF2', salt: fromHex(saltHex), iterations: 100000, hash: 'SHA-256' }, key, 256);
    const a = fromHex(hashHex), b = new Uint8Array(bits);
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
    return diff === 0;
  } catch { return false; }
}

/* ---------- db helpers (D1) ---------- */

async function newGid(db) {
  let g;
  do {
    const n = crypto.getRandomValues(new Uint32Array(3));
    g = `${1000 + (n[0] % 9000)}-${100 + (n[1] % 900)}-${100 + (n[2] % 900)}`;
  } while (await db.prepare('SELECT 1 AS x FROM tuition_requests WHERE gid=?').bind(g).first());
  return g;
}

/* Auto sign-out: a login lasts at most SESSION_HOURS, then the session is
   deleted server-side and the member must sign in again. */
const SESSION_HOURS = 12;
async function auth(request, db) {
  const t = (request.headers.get('Authorization') || '').replace('Bearer ', '');
  if (!t) return null;
  const s = await db.prepare('SELECT person_id, created_at FROM sessions WHERE token=?').bind(t).first();
  if (!s) return null;
  const ageMs = Date.now() - Date.parse(String(s.created_at).replace(' ', 'T') + 'Z');
  if (!(ageMs >= 0) || ageMs > SESSION_HOURS * 3600 * 1000) {
    await db.prepare('DELETE FROM sessions WHERE token=?').bind(t).run();
    return null;
  }
  return db.prepare('SELECT * FROM registered_people WHERE id=?').bind(s.person_id).first();
}

/* Stored notifications: they stay in the member's bell panel until the
   member deletes them — nothing here is recomputed or resurrected. */
async function notify(db, personId, text, gid) {
  try { await db.prepare('INSERT INTO notifications(person_id,text,gid) VALUES(?,?,?)').bind(personId, text, gid || null).run(); } catch (e) { /* a notification must never block the main action */ }
}

/* ---------- email alerts (2.1) ----------
   Email goes out through Cloudflare Email Sending (a `send_email`
   binding, variable name EMAIL). That binding is NOT set up yet — the
   domain still has to be onboarded and the binding added in the
   Cloudflare dashboard (see docs/EMAIL_SETUP.md — 2-minute step for the
   site owner). Until then sendMail is a safe no-op: the in-site bell
   stays the record, and a missing binding can never break a request,
   payment or accept. Nothing here invents credentials. */
const SITE_URL = 'https://d2dmicroedu-com.du-naimul2024.workers.dev';
/* CHANGE THIS when onboarding: the From address must belong to a domain
   onboarded for Email Sending in the Cloudflare dashboard. */
const EMAIL_FROM = 'microedu@microedu.eu.org';
async function sendMail(env, to, subject, text) {
  try {
    if (!env || !env.EMAIL || !to) return false;
    await env.EMAIL.send({ from: EMAIL_FROM, to, subject, text });
    return true;
  } catch (e) { console.log('sendMail failed:', e && e.message); return false; }
}
/* Email alert to one member (looks up their real email address — the
   public anonymous mask does not apply here). Returns false when email
   is not configured or the member has no email; never throws. */
async function mailTo(db, personId, subject, text, env) {
  try {
    const p = await db.prepare('SELECT email FROM registered_people WHERE id=?').bind(personId).first();
    if (!p || !p.email) return false;
    return await sendMail(env, p.email, subject, text);
  } catch { return false; }
}

/* Completed classes + average stars for a teacher (1.5): from the
   requests they finished and the feedback left on those classes. */
async function teacherStats(db, teacherId) {
  const c = await db.prepare("SELECT COUNT(*) AS n FROM tuition_requests WHERE teacher_id=? AND status='Done'").bind(teacherId).first();
  const r = await db.prepare("SELECT AVG(f.ranking) AS avg, COUNT(f.ranking) AS n FROM feedback_evaluation f JOIN tuition_requests t ON t.gid=f.gid WHERE t.teacher_id=? AND f.ranking IS NOT NULL").bind(teacherId).first();
  /* Trust signals: how fast this teacher usually answers, and how many
     students came back for a second class. */
  const resp = await db.prepare("SELECT AVG((julianday(responded_at)-julianday(created_at))*1440) AS mins, COUNT(*) AS n FROM tuition_requests WHERE teacher_id=? AND responded_at IS NOT NULL").bind(teacherId).first();
  const rep = await db.prepare("SELECT COUNT(*) AS n FROM (SELECT student_id FROM tuition_requests WHERE teacher_id=? AND status='Done' GROUP BY student_id HAVING COUNT(*)>=2)").bind(teacherId).first();
  return { completed: c ? c.n : 0, rating_avg: r && r.avg !== null ? Math.round(Number(r.avg) * 10) / 10 : null, rating_count: r ? r.n : 0, response_avg_min: resp && resp.mins !== null ? Math.round(Number(resp.mins)) : null, repeat_students: rep ? rep.n : 0 };
}
/* Profile completeness: 8 CV fields + photo + structured availability. */
function completeness(p, cv) {
  if (!cv) return 0;
  const fields = ['education', 'university', 'profession', 'experience', 'speciality', 'subjects', 'level', 'address'];
  let n = fields.filter(f => cv[f]).length;
  if (p && p.photo_data) n++;
  if (cv.avail_days) n++;
  return Math.round(n / 10 * 100);
}

const pub = p => p && ({
  id: p.id, role: p.role, name: p.name, email: p.email,
  phone: p.phone, mobile: p.mobile, picture: p.picture, created_at: p.created_at,
  photo_data: p.photo_data || null, photo_mode: p.photo_mode || 'personal',
  group_name: p.group_name || null,
});

/* Public view: anonymous members are masked — no name, contacts or photo. */
const pubPublic = p => {
  const v = pub(p);
  if (!v) return v;
  if (v.photo_mode === 'anonymous') {
    return { ...v, name: 'Anonymous', email: null, phone: null, mobile: null, picture: null, photo_data: null, group_name: null, anonymous: true };
  }
  return v;
};

/* Teacher-card view (suggestions, name search): qualifications and track
   record only — never contact details. Contact happens through the
   request flow and microedu, not by handing out emails and phones. */
const pubCard = p => {
  const v = pubPublic(p);
  if (!v) return v;
  const { email, phone, mobile, picture, ...rest } = v;
  return rest;
};

// Returns undefined (not null) when absent, mirroring the Node server's JSON shape.
async function cvOf(db, id) {
  return (await db.prepare('SELECT * FROM cv_details WHERE person_id=?').bind(id).first()) || undefined;
}

/* The class link is never sent in list/detail responses — it is handed out
   only by POST /api/requests/join, inside the booked time window. */
const stripLink = r => r && ({ ...r, class_link: null });

/* One teacher per help need: when a student commits to one teacher for a
   subject+topic (pays, or confirms a free/time class), the student's other
   Pending requests for that same need go INACTIVE for one day (on hold) —
   not cancelled. If the chosen teacher does not work out and the student
   raises an issue (refund), the hold is cleared at once and the student can
   take help from one of the others instead. */
async function holdSiblings(db, r) {
  const until = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
  await db.prepare("UPDATE tuition_requests SET on_hold_until=? WHERE student_id=? AND subject=? AND topic=? AND gid<>? AND status='Pending'")
    .bind(until, r.student_id, r.subject, r.topic, r.gid).run();
}
async function clearSiblingHolds(db, r) {
  await db.prepare("UPDATE tuition_requests SET on_hold_until=NULL WHERE student_id=? AND subject=? AND topic=? AND gid<>? AND status='Pending'")
    .bind(r.student_id, r.subject, r.topic, r.gid).run();
}

/* Delete a task at any moment (user rule, 12 Dec 2026): either the
   student or the teacher can delete a request in any state. A finished
   class is only hidden from the deleter's view (record kept). A live
   booking is cancelled; money still held with microedu is refunded to
   the student in full. Time credit moves only at Done, so a cancelled
   time class needs no return. The other side is always told. */
async function deleteTask(db, me, r, reason) {
  const iAmStudent = r.student_id === me.id;
  const hideCol = iAmStudent ? 'hidden_student' : 'hidden_teacher';
  if (['Done', 'Cancelled'].includes(r.status)) {
    await db.prepare('UPDATE tuition_requests SET ' + hideCol + '=1 WHERE gid=?').bind(r.gid).run();
    return { cancelled: false, refunded: false, hidden: true };
  }
  const pay = await db.prepare('SELECT * FROM payments WHERE gid=? ORDER BY id DESC LIMIT 1').bind(r.gid).first();
  let refunded = false;
  if (pay && pay.escrow_status === 'Held' && Number(r.amount_bdt) > 0) {
    await db.prepare("UPDATE payments SET escrow_status='Refunded', refund_reason=? WHERE gid=?")
      .bind(reason || ('Deleted by ' + (iAmStudent ? 'student' : 'teacher')), r.gid).run();
    refunded = true;
  } else if (pay && pay.trxid && !Number(pay.verified) && !Number(pay.rejected)) {
    /* Payment submitted but not yet verified: mark it rejected so the
       admin queue clears; microedu refunds the bKash money manually. */
    await db.prepare('UPDATE payments SET rejected=1 WHERE gid=?').bind(r.gid).run();
    if (me.id !== 1) await notify(db, 1, '⚠️ A class with an unverified bKash payment was deleted (' + r.subject + ' · ' + r.topic + ', GID ' + r.gid + ', TrxID ' + pay.trxid + '). Please refund the student.', r.gid);
  }
  await db.prepare("UPDATE tuition_requests SET status='Cancelled', " + hideCol + "=1 WHERE gid=?").bind(r.gid).run();
  const otherId = iAmStudent ? r.teacher_id : r.student_id;
  await notify(db, otherId, '🗑️ ' + me.name + ' deleted this task (' + r.subject + ' · ' + r.topic + ').' +
    (refunded ? ' The held payment was refunded to the student in full.' : '') + (reason ? ' Reason: ' + reason : ''), r.gid);
  if (refunded && me.id !== 1) await notify(db, 1, '↩️ A deleted task refunded held money (' + r.subject + ' · ' + r.topic + ', GID ' + r.gid + ').', r.gid);
  await clearSiblingHolds(db, r);
  return { cancelled: true, refunded, hidden: true };
}

/* Completion gate (user rule, 3 Dec 2026): after a session's time is
   over, the student must close it — mark Done, or refund with a reason.
   Until then they cannot create new requests or attend other classes.
   Returns the student's oldest finished-but-unclosed class, if any. */
async function unresolvedClass(db, studentId) {
  const rows = (await db.prepare("SELECT * FROM tuition_requests WHERE student_id=? AND status IN ('Confirm','Ongoing') ORDER BY id ASC").bind(studentId).all()).results;
  for (const r of rows) { const w = joinWindow(r); if (!w.ok && w.reason === 'ended') return r; }
  return null;
}
const unresolvedMsg = r => 'Finish your last class first: the ' + r.subject + ' session (GID ' + r.gid + ') is over but not closed. Mark it Done, or refund it with a reason — then new requests and classes open again.';

/* Stale-pending housekeeping, run lazily when a member loads their
   dashboard: a request still Pending 7 days after it was sent (teacher
   never answered, or accepted but never paid/confirmed) closes itself so
   dashboards stay clean; both sides are told, and held sibling requests
   become active again. A one-time warning goes out at day 5. Rows with a
   live bKash TrxID awaiting verification are never swept — real money is
   in flight — and neither are rows currently on hold for a sibling. */
function sessionEndMs(r) {
  if (!r.class_start) return null;
  const start = Date.parse(r.class_start);
  if (isNaN(start)) return null;
  const mins = (Number(r.hours) || 1) * 60 + (r.extension_status === 'Approved' ? (Number(r.extension_minutes) || 0) : 0);
  return start + mins * 60000;
}

/* Settles a class as Done: status, teacher payout (wallet credit, time
   transfer, or free-class time earn), escrow release, sibling cleanup,
   teacher notification. Used by the student's Done and by auto-release. */
async function settleDone(db, r, auto) {
  await db.prepare("UPDATE tuition_requests SET status='Done' WHERE gid=?").bind(r.gid).run();
  const mins = Math.round((Number(r.hours) || 1) * 60);
  const timeExists = await db.prepare("SELECT 1 AS x FROM time_entries WHERE gid=? AND kind='earn'").bind(r.gid).first();
  if (r.pay_with === 'time') {
    /* Time-paid class: the student's time credit moves to the teacher. */
    if (!timeExists) {
      await db.prepare("INSERT INTO time_entries(person_id,gid,topic,minutes,kind) VALUES(?,?,?,?,'earn')").bind(r.teacher_id, r.gid, r.topic, mins).run();
      await db.prepare("INSERT INTO time_entries(person_id,gid,topic,minutes,kind) VALUES(?,?,?,?,'spend')").bind(r.student_id, r.gid, r.topic, -mins).run();
    }
  } else if (Number(r.amount_bdt) > 0) {
    const exists = await db.prepare("SELECT 1 AS x FROM wallet_entries WHERE gid=? AND kind='credit'").bind(r.gid).first();
    if (!exists) await db.prepare("INSERT INTO wallet_entries(person_id,gid,topic,amount_bdt,kind) VALUES(?,?,?,?,'credit')")
      .bind(r.teacher_id, r.gid, r.topic, r.amount_bdt).run();
  } else if (!timeExists) {
    /* Free class: the teacher earns the time as time-bank credit. */
    await db.prepare("INSERT INTO time_entries(person_id,gid,topic,minutes,kind) VALUES(?,?,?,?,'earn')").bind(r.teacher_id, r.gid, r.topic, mins).run();
  }
  await db.prepare("UPDATE payments SET escrow_status='Released' WHERE gid=?").bind(r.gid).run();
  /* Service properly received: the other teachers for this help are
     removed for good. */
  await deleteSiblingsFinal(db, r);
  const autoNote = auto ? ' (auto-released: the student did not respond within 7 days)' : '';
  if (r.pay_with === 'time' || Number(r.amount_bdt) <= 0) {
    await notify(db, r.teacher_id, '⏳ Class done — ' + mins + ' minutes of time credit added to your time bank (' + r.subject + ').' + autoNote, r.gid);
  } else {
    await notify(db, r.teacher_id, '💰 Class done — BDT ' + r.amount_bdt + ' added to your wallet (' + r.subject + ').' + autoNote, r.gid);
  }
}

/* Auto-release (user rule, 3 Dec 2026): a finished session the student
   neither marks Done nor refunds must not hold the teacher's payment
   forever. Reminder on day 1 and day 5 after the session ends; on
   day 7 the payment releases to the teacher exactly as a Done would.
   Runs lazily, like sweepStale. */
async function sweepAutoRelease(db) {
  const rows = (await db.prepare("SELECT * FROM tuition_requests WHERE status IN ('Confirm','Ongoing')").all()).results;
  for (const r of rows) {
    const end = sessionEndMs(r);
    if (!end) continue;
    const ageDays = (Date.now() - end) / 86400000;
    if (ageDays < 1) continue;
    if (ageDays >= 7) {
      /* Money safety: never auto-release an unverified payment. */
      if (r.pay_with !== 'time' && Number(r.amount_bdt) > 0) {
        const pay = await db.prepare('SELECT verified, escrow_status FROM payments WHERE gid=? ORDER BY id DESC LIMIT 1').bind(r.gid).first();
        if (!pay || !pay.verified || pay.escrow_status !== 'Held') continue;
      }
      await db.prepare('UPDATE tuition_requests SET auto_released=1 WHERE gid=?').bind(r.gid).run();
      await settleDone(db, r, true);
      await notify(db, r.student_id, '⏰ Your ' + r.subject + ' session was auto-released to the teacher: 7 days passed without Done or a refund request. Your new requests and classes are open again.', r.gid);
      await notify(db, 1, '⏰ Auto-release: ' + r.subject + ' class (GID ' + r.gid + ') released to the teacher after 7 days without a student response.', r.gid);
    } else if (ageDays >= 5 && !r.resolve_reminded5) {
      await db.prepare('UPDATE tuition_requests SET resolve_reminded5=1, resolve_reminded1=1 WHERE gid=?').bind(r.gid).run();
      await notify(db, r.student_id, '⚠️ Your ' + r.subject + ' session finished 5 days ago. Mark it Done, or refund it with a reason — in 2 days the payment releases to the teacher automatically.', r.gid);
    } else if (ageDays >= 1 && !r.resolve_reminded1) {
      await db.prepare('UPDATE tuition_requests SET resolve_reminded1=1 WHERE gid=?').bind(r.gid).run();
      await notify(db, r.student_id, '⏰ Your ' + r.subject + ' session is finished. Please mark it Done, or refund it with a reason. If you do nothing, the payment releases to the teacher automatically 7 days after the session.', r.gid);
    }
  }
}

/* 10-minutes-before reminder: when a confirmed class is about to start,
   both the student and the teacher get one notification (and email when
   the mail binding exists) saying the class link opens now. Runs lazily
   on dashboard loads, like the other sweeps. */
async function sweepRemindSoon(db, env) {
  const rows = (await db.prepare("SELECT * FROM tuition_requests WHERE status IN ('Confirm','Ongoing') AND class_start IS NOT NULL AND COALESCE(reminded_10,0)=0 ORDER BY id ASC LIMIT 50").all()).results;
  const now = Date.now();
  for (const r of rows) {
    const start = Date.parse(r.class_start);
    if (isNaN(start)) continue;
    if (now >= start - 10 * 60000 && now <= start + 5 * 60000) {
      await db.prepare('UPDATE tuition_requests SET reminded_10=1 WHERE gid=?').bind(r.gid).run();
      const text = '🔔 Your ' + r.subject + ' class starts in 10 minutes — the class link is open now. Join from your dashboard.';
      await notify(db, r.student_id, text, r.gid);
      await notify(db, r.teacher_id, text, r.gid);
      await mailTo(db, r.student_id, 'microedu class in 10 minutes', text, env);
      await mailTo(db, r.teacher_id, 'microedu class in 10 minutes', text, env);
    }
  }
}

async function sweepStale(db) {
  const stale = (await db.prepare(`SELECT r.* FROM tuition_requests r
    WHERE r.status='Pending' AND r.created_at < datetime('now','-7 days')
      AND (r.on_hold_until IS NULL OR r.on_hold_until < datetime('now'))
      AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.gid=r.gid AND p.trxid IS NOT NULL AND p.trxid<>'' AND COALESCE(p.rejected,0)=0 AND COALESCE(p.verified,0)=0)
    ORDER BY r.id ASC LIMIT 50`).all()).results;
  for (const r of stale) {
    await db.prepare("UPDATE tuition_requests SET status='Cancelled' WHERE gid=? AND status='Pending'").bind(r.gid).run();
    await clearSiblingHolds(db, r);
    await notify(db, r.student_id, '⌛ Your request (' + r.subject + ' · ' + r.topic + ') was closed automatically — it stayed pending for 7 days without being completed. You can send a new request anytime.', r.gid);
    await notify(db, r.teacher_id, '⌛ A request (' + r.subject + ' · ' + r.topic + ') was closed automatically — it stayed pending for 7 days. No action is needed.', r.gid);
  }
  const warn = (await db.prepare(`SELECT r.* FROM tuition_requests r
    WHERE r.status='Pending' AND COALESCE(r.stale_warned,0)=0 AND r.created_at < datetime('now','-5 days')
      AND (r.on_hold_until IS NULL OR r.on_hold_until < datetime('now'))
      AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.gid=r.gid AND p.trxid IS NOT NULL AND p.trxid<>'' AND COALESCE(p.rejected,0)=0 AND COALESCE(p.verified,0)=0)
    ORDER BY r.id ASC LIMIT 50`).all()).results;
  for (const r of warn) {
    await db.prepare('UPDATE tuition_requests SET stale_warned=1 WHERE gid=?').bind(r.gid).run();
    if (r.teacher_response === 'Accepted')
      await notify(db, r.student_id, '⏰ Your ' + r.subject + ' class is accepted but not completed yet — it will close automatically in 2 days if it stays pending. Pay or confirm it, or cancel it from your dashboard.', r.gid);
    else
      await notify(db, r.teacher_id, '⏰ A student request (' + r.subject + ' · ' + r.topic + ') is waiting for your answer — it will close automatically in 2 days. Accept or decline it from your dashboard.', r.gid);
  }
}
const onHold = r => !!(r.on_hold_until && new Date(r.on_hold_until).getTime() > Date.now());
/* Once the chosen class is Done — the service was properly received — the
   other teachers' requests for that same help are removed for good. */
async function deleteSiblingsFinal(db, r) {
  /* Tell each dropped teacher their request closed — otherwise it just
     vanishes from their dashboard with no explanation. */
  const sibs = (await db.prepare("SELECT gid, teacher_id FROM tuition_requests WHERE student_id=? AND subject=? AND topic=? AND gid<>? AND status='Pending'")
    .bind(r.student_id, r.subject, r.topic, r.gid).all()).results;
  for (const s of sibs) await notify(db, s.teacher_id, 'ℹ️ The student completed this help (' + r.subject + ' · ' + r.topic + ') with another teacher, so this request is now closed. Thank you for your willingness.', s.gid);
  await db.prepare("DELETE FROM tuition_requests WHERE student_id=? AND subject=? AND topic=? AND gid<>? AND status='Pending'")
    .bind(r.student_id, r.subject, r.topic, r.gid).run();
}

/* Join window: opens 10 minutes before the booked start, closes exactly
   when the booked time limit finishes (start + booked hours + approved
   extension minutes) — the session ends automatically at the limit.
   Bookings without a class_start (older ones) have no window check. */
function joinWindow(r) {
  if (!r.class_start) return { ok: true };
  const start = Date.parse(r.class_start);
  if (isNaN(start)) return { ok: true };
  const now = Date.now();
  const open = start - 10 * 60000;
  const mins = (Number(r.hours) || 1) * 60 + (r.extension_status === 'Approved' ? (Number(r.extension_minutes) || 0) : 0);
  const close = start + mins * 60000;
  if (now < open) return { ok: false, reason: 'too_early' };
  if (now > close) return { ok: false, reason: 'ended' };
  return { ok: true, closes_at: new Date(close).toISOString() };
}

async function walletBalance(db, id) {
  const r = await db.prepare('SELECT COALESCE(SUM(amount_bdt),0) AS t FROM wallet_entries WHERE person_id=?').bind(id).first();
  return r.t;
}

/* Time bank: minutes earned by teaching free / time-paid classes, minus
   minutes spent learning from teachers who accept time exchange. */
async function timeBalance(db, id) {
  const r = await db.prepare('SELECT COALESCE(SUM(minutes),0) AS t FROM time_entries WHERE person_id=?').bind(id).first();
  return r.t;
}

/* ---------- routes (same contract as server/server.js) ---------- */


/* Daily.co video: one private room per task, token per person, no
   login for student/teacher, screen share inside. Key set by admin. */
async function dailyJoin(db, me, r, closesAt) {
  const row = await db.prepare("SELECT value FROM settings WHERE key='daily_api_key'").first().catch(() => null);
  const key = row && row.value;
  if (!key) return null;
  const name = 'microedu-' + String(r.gid).replace(/[^a-zA-Z0-9]/g, '');
  const exp = Math.floor((closesAt ? Date.parse(closesAt) : Date.now() + 3600000) / 1000) + 1800;
  const H = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + key };
  let roomUrl = null;
  const cr = await fetch('https://api.daily.co/v1/rooms', { method: 'POST', headers: H, body: JSON.stringify({ name, privacy: 'private', properties: { exp, max_participants: 2, enable_screenshare: true, enable_chat: true, eject_at_room_exp: true } }) });
  if (cr.ok) roomUrl = (await cr.json()).url;
  else {
    const gr = await fetch('https://api.daily.co/v1/rooms/' + name, { headers: H });
    if (gr.ok) roomUrl = (await gr.json()).url;
  }
  if (!roomUrl) return null;
  const tr = await fetch('https://api.daily.co/v1/meeting-tokens', { method: 'POST', headers: H, body: JSON.stringify({ properties: { room_name: name, user_name: me.name || 'microedu member', is_owner: me.id === r.teacher_id, exp } }) });
  if (!tr.ok) return null;
  const token = (await tr.json()).token;
  return roomUrl + '?t=' + token;
}

const routes = {
  /* Self-initialisation: creates the (empty) tables if they do not exist.
     Idempotent and unauthenticated by design — it only runs
     CREATE ... IF NOT EXISTS statements, never reads or writes user data.
     Errors surface through the entry point as {error} with status 500. */
  'GET /api/init-db': async (request, db) => {
    await runSchema(db);
    await runMigrations(db);
    return send({ ok: true, initialized: true }, 200);
  },

  'POST /api/init-db': async (request, db) => {
    await runSchema(db);
    await runMigrations(db);
    return send({ ok: true, initialized: true }, 200);
  },

  /* Two-step registration (no roles): step 1 is basic — name, email,
     password, phone — and the member can learn right away. Step 2, the
     full teacher profile, is completed later via /api/teacher-profile.
     A full CV sent with registration is still accepted (older forms). */
  'POST /api/register': async (request, db) => {
    const b = await body(request);
    for (const f of ['name', 'email', 'password']) if (!b[f]) return send({ error: 'Missing field: ' + f }, 400);
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(b.email).trim())) return send({ error: 'Please enter a valid email address' }, 400);
    if (String(b.password).length < 6) return send({ error: 'Password must be at least 6 characters' }, 400);
    /* One account per email, however the capital letters are typed —
       sign-in matches emails case-insensitively, so registration must too. */
    if (await db.prepare('SELECT 1 AS x FROM registered_people WHERE LOWER(email)=LOWER(?)').bind(String(b.email).trim()).first())
      return send({ error: 'Email already registered' }, 409);
    const photoMode = ['personal', 'group', 'anonymous'].includes(b.photo_mode) ? b.photo_mode : 'personal';
    const photoData = photoMode !== 'anonymous' && typeof b.photo_data === 'string' && b.photo_data.startsWith('data:image/') && b.photo_data.length <= 500000 ? b.photo_data : null;
    /* The legacy role column keeps its old CHECK constraint; new members
       are stored as 'Other' and being a teacher is decided solely by the
       completed teacher profile (cv_details.teacher_ready). */
    const role = ['Teacher', 'Student', 'Other'].includes(b.role) ? b.role : 'Other';
    const info = await db.prepare('INSERT INTO registered_people(role,name,email,phone,mobile,password_hash,picture,photo_data,photo_mode,group_name) VALUES(?,?,?,?,?,?,?,?,?,?)')
      .bind(role, b.name, b.email, b.phone || null, b.mobile || null, await hashPw(b.password), b.picture || null, photoData, photoMode, photoMode === 'group' ? (b.group_name || null) : null).run();
    const pid = Number(info.meta.last_row_id);
    const cv = b.cv || {};
    const cvReq = ['education', 'university', 'profession', 'experience', 'speciality', 'subjects', 'level', 'address'];
    const fullCv = cvReq.every(f => cv[f]);
    const pricing = ['hourly', 'bidding', 'free'].includes(cv.pricing_type) ? cv.pricing_type : 'hourly';
    const rate = pricing === 'free' ? 0 : (Number(cv.rate_bdt_per_hour) || 500);
    await db.prepare('INSERT INTO cv_details(person_id,education,university,profession,position,experience,speciality,subjects,level,address,available_time,rate_bdt_per_hour,pricing_type,expertise_time,teacher_ready,accepts_time_exchange,cv_file_name) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .bind(pid, cv.education || '', cv.university || '', cv.profession || '', cv.position || null, cv.experience || '', cv.speciality || '', cv.subjects || '', cv.level || '', cv.address || '', cv.available_time || null, rate, pricing, cv.expertise_time || null, fullCv ? 1 : 0, cv.accepts_time_exchange ? 1 : 0, cv.cv_file_name || null).run();
    const token = randomHex(24);
    await db.prepare('INSERT INTO sessions(token,person_id) VALUES(?,?)').bind(token, pid).run();
    const person = await db.prepare('SELECT * FROM registered_people WHERE id=?').bind(pid).first();
    return send({ person: pub(person), cv: await cvOf(db, pid), token }, 201);
  },

  /* Step 2: complete (or update) the teacher profile. Teachers carry the
     responsibility, so every field is required here. Saving this profile
     is what makes the member appear in the teacher list. */
  'POST /api/teacher-profile': async (request, db) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    const b = await body(request);
    const cv = b.cv || b;
    const cvReq = ['education', 'university', 'profession', 'experience', 'speciality', 'subjects', 'level', 'address'];
    for (const f of cvReq) if (!cv[f]) return send({ error: 'Teacher profile is incomplete. Missing field: ' + f }, 400);
    const pricing = ['hourly', 'bidding', 'free'].includes(cv.pricing_type) ? cv.pricing_type : 'hourly';
    const rate = pricing === 'free' ? 0 : (Number(cv.rate_bdt_per_hour) || 500);
    const acceptsTime = cv.accepts_time_exchange ? 1 : 0;
    /* Structured availability: days + daily window. available_time keeps
       a readable summary for older displays. */
    const DAYS = ['Sat', 'Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri'];
    const availDays = Array.isArray(cv.avail_days) ? cv.avail_days.filter(d => DAYS.includes(d)) : (typeof cv.avail_days === 'string' ? cv.avail_days.split(',').map(s => s.trim()).filter(d => DAYS.includes(d)) : []);
    const okTime = t => /^([01]\d|2[0-3]):[0-5]\d$/.test(t || '');
    const availStart = okTime(cv.avail_start) ? cv.avail_start : null;
    const availEnd = okTime(cv.avail_end) ? cv.avail_end : null;
    const fmtT = t => { if (!t) return ''; const [h, m] = t.split(':').map(Number); const ap = h >= 12 ? 'pm' : 'am'; return ((h % 12) || 12) + (m ? ':' + String(m).padStart(2, '0') : '') + ap; };
    const availText = availDays.length ? availDays.join(', ') + (availStart && availEnd ? ' · ' + fmtT(availStart) + '–' + fmtT(availEnd) : '') : (cv.available_time || null);
    const existing = await cvOf(db, me.id);
    if (existing) {
      await db.prepare('UPDATE cv_details SET education=?,university=?,profession=?,position=?,experience=?,speciality=?,subjects=?,level=?,address=?,available_time=?,rate_bdt_per_hour=?,pricing_type=?,expertise_time=?,teacher_ready=1,accepts_time_exchange=?,cv_file_name=?,avail_days=?,avail_start=?,avail_end=? WHERE person_id=?')
        .bind(cv.education, cv.university, cv.profession, cv.position || null, cv.experience, cv.speciality, cv.subjects, cv.level, cv.address, availText, rate, pricing, cv.expertise_time || null, acceptsTime, cv.cv_file_name || existing.cv_file_name || null, availDays.join(',') || null, availStart, availEnd, me.id).run();
    } else {
      await db.prepare('INSERT INTO cv_details(person_id,education,university,profession,position,experience,speciality,subjects,level,address,available_time,rate_bdt_per_hour,pricing_type,expertise_time,teacher_ready,accepts_time_exchange,cv_file_name,avail_days,avail_start,avail_end) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
        .bind(me.id, cv.education, cv.university, cv.profession, cv.position || null, cv.experience, cv.speciality, cv.subjects, cv.level, cv.address, availText, rate, pricing, cv.expertise_time || null, 1, acceptsTime, cv.cv_file_name || null, availDays.join(',') || null, availStart, availEnd).run();
    }
    return send({ person: pub(me), cv: await cvOf(db, me.id) }, 200);
  },

  'POST /api/signin': async (request, db) => {
    const b = await body(request);
    /* Sign in with the email address OR the numeric member ID. */
    const ident = String(b.email || '').trim();
    const p = /^\d+$/.test(ident)
      ? await db.prepare('SELECT * FROM registered_people WHERE id=?').bind(Number(ident)).first()
      : await db.prepare('SELECT * FROM registered_people WHERE LOWER(email)=LOWER(?)').bind(ident).first();
    if (!p || !(await verifyPw(b.password || '', p.password_hash)))
      return send({ found: false, error: 'Invalid email or password' }, 401);
    const token = randomHex(24);
    await db.prepare('INSERT INTO sessions(token,person_id) VALUES(?,?)').bind(token, p.id).run();
    return send({ found: true, person: pub(p), cv: await cvOf(db, p.id), token }, 200);
  },

  /* Forgot password: the member asks from the sign-in page; the request
     lands in the site owner's admin card, microedu resets the account to
     the common starter password (meta1234) and tells the member on
     Gmail. The member then signs in and changes it. The response is the
     same whether or not the email exists, so accounts cannot be probed. */
  'POST /api/password/forgot': async (request, db) => {
    const b = await body(request);
    const email = String(b.email || '').trim();
    if (email) {
      const p = await db.prepare('SELECT * FROM registered_people WHERE LOWER(email)=LOWER(?)').bind(email).first();
      if (p) {
        const open = await db.prepare('SELECT 1 AS x FROM password_resets WHERE person_id=? AND done=0').bind(p.id).first();
        if (!open) await db.prepare('INSERT INTO password_resets(person_id,email) VALUES(?,?)').bind(p.id, p.email).run();
      }
    }
    return send({ ok: true }, 200);
  },

  'GET /api/password-resets': async (request, db) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    if (me.id !== 1) return send({ error: 'microedu admin only' }, 403);
    const rows = (await db.prepare('SELECT r.id, r.person_id, r.email, r.created_at, p.name FROM password_resets r JOIN registered_people p ON p.id=r.person_id WHERE r.done=0 ORDER BY r.id').all()).results;
    return send({ resets: rows }, 200);
  },

  'POST /api/password-resets/reset': async (request, db) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    if (me.id !== 1) return send({ error: 'microedu admin only' }, 403);
    const b = await body(request);
    const r = await db.prepare('SELECT * FROM password_resets WHERE id=? AND done=0').bind(Number(b.id) || 0).first();
    if (!r) return send({ error: 'Request not found' }, 404);
    await db.prepare('UPDATE registered_people SET password_hash=? WHERE id=?').bind(await hashPw('meta1234'), r.person_id).run();
    await db.prepare('UPDATE password_resets SET done=1 WHERE id=?').bind(r.id).run();
    return send({ ok: true, email: r.email }, 200);
  },

  'POST /api/password-resets/dismiss': async (request, db) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    if (me.id !== 1) return send({ error: 'microedu admin only' }, 403);
    const b = await body(request);
    await db.prepare('UPDATE password_resets SET done=1 WHERE id=?').bind(Number(b.id) || 0).run();
    return send({ ok: true }, 200);
  },

  'GET /api/me': async (request, db) => {
    const me = await auth(request, db);
    if (!me) return send({ error: 'Sign in required' }, 401);
    return send({ person: pub(me), cv: await cvOf(db, me.id) }, 200);
  },

  /* Change own password (signed in). Members receive a simple starter
     password from microedu and can replace it with their own here. */
  'POST /api/me/password': async (request, db) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    const b = await body(request);
    if (!b.new_password || String(b.new_password).length < 6) return send({ error: 'New password must be at least 6 characters' }, 400);
    if (!(await verifyPw(b.current_password || '', me.password_hash))) return send({ error: 'Current password is wrong' }, 403);
    await db.prepare('UPDATE registered_people SET password_hash=? WHERE id=?').bind(await hashPw(String(b.new_password)), me.id).run();
    return send({ ok: true }, 200);
  },

  /* Update own basic details: name, phone, mobile and how the member
     appears (personal photo / group photo / anonymous). Teacher/CV fields
     are updated through /api/teacher-profile. A new photo is applied only
     when a fresh data URL is sent; anonymous always drops the photo. */
  'POST /api/me/update': async (request, db) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    const b = await body(request);
    const name = (b.name || '').trim() || me.name;
    const photoMode = ['personal', 'group', 'anonymous'].includes(b.photo_mode) ? b.photo_mode : (me.photo_mode || 'personal');
    let photoData = me.photo_data || null;
    if (photoMode === 'anonymous') photoData = null;
    else if (b.photo_data === '') photoData = null;
    else if (typeof b.photo_data === 'string' && b.photo_data.startsWith('data:image/') && b.photo_data.length <= 500000) photoData = b.photo_data;
    await db.prepare('UPDATE registered_people SET name=?,phone=?,mobile=?,photo_data=?,photo_mode=?,group_name=? WHERE id=?')
      .bind(name, b.phone !== undefined ? (b.phone || null) : me.phone, b.mobile !== undefined ? (b.mobile || null) : me.mobile, photoData, photoMode, photoMode === 'group' ? (b.group_name || null) : null, me.id).run();
    const person = await db.prepare('SELECT * FROM registered_people WHERE id=?').bind(me.id).first();
    return send({ person: pub(person), cv: await cvOf(db, me.id) }, 200);
  },

  /* Public counts only — no names, emails or phones (1.2). The home page
     counters read this, so they work for signed-out visitors too. */
  'GET /api/stats': async (request, db) => {
    const t = await db.prepare('SELECT COUNT(*) AS c FROM cv_details WHERE teacher_ready=1').first();
    const tt = await db.prepare('SELECT COUNT(*) AS c FROM cv_details WHERE teacher_ready=1 AND accepts_time_exchange=1').first();
    const m = await db.prepare('SELECT COUNT(*) AS c FROM registered_people').first();
    return send({ counts: { teachers: t ? t.c : 0, members: m ? m.c : 0, time_teachers: tt ? tt.c : 0 } }, 200);
  },

  /* Registered People list (Decision A): signed-in members only. The
     full member rows (names, emails, phones) are no longer public. */
  'GET /api/people': async (request, db) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    const rows = (await db.prepare('SELECT * FROM registered_people ORDER BY id').all()).results;
    const people = [];
    for (const p of rows) {
      const subscription = (await db.prepare('SELECT * FROM subscriptions WHERE person_id=? ORDER BY id DESC LIMIT 1').bind(p.id).first()) || null;
      people.push({ ...pubPublic(p), cv: await cvOf(db, p.id), subscription });
    }
    const tRow = await db.prepare('SELECT COUNT(*) AS c FROM cv_details WHERE teacher_ready=1').first();
    const teachersCount = tRow ? tRow.c : 0;
    const ttRow = await db.prepare('SELECT COUNT(*) AS c FROM cv_details WHERE teacher_ready=1 AND accepts_time_exchange=1').first();
    /* Teacher/Student keys are kept for older pages; teachers/members are
       the real counts now that registration has no roles. */
    const counts = { teachers: teachersCount, members: people.length, time_teachers: ttRow ? ttRow.c : 0, Teacher: teachersCount, Student: people.length - teachersCount, Other: 0 };
    return send({ counts, total: people.length, people }, 200);
  },

  'GET /api/teachers': async (request, db) => {
    /* Powers the I Need Help name search — signed-in members only, and
       contact details are never included (see pubCard). */
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    const rows = (await db.prepare('SELECT p.* FROM registered_people p JOIN cv_details c ON c.person_id=p.id WHERE c.teacher_ready=1 ORDER BY p.id').all()).results;
    const favs = new Set(((await db.prepare('SELECT teacher_id FROM favourites WHERE person_id=?').bind(me.id).all()).results || []).map(x => x.teacher_id));
    const teachers = [];
    for (const p of rows) { const cv = await cvOf(db, p.id); teachers.push({ ...pubCard(p), cv, ...(await teacherStats(db, p.id)), completeness: completeness(p, cv), fav: favs.has(p.id) }); }
    return send({ teachers }, 200);
  },

  /* Favourite teachers: one tap to keep a teacher for quick rebooking. */
  'POST /api/favourites/toggle': async (request, db) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    const b = await body(request);
    const tid = Number(b.teacher_id) || 0;
    if (!tid || tid === me.id) return send({ error: 'Teacher not found' }, 400);
    const t = await db.prepare('SELECT id FROM registered_people WHERE id=?').bind(tid).first();
    if (!t) return send({ error: 'Teacher not found' }, 404);
    const has = await db.prepare('SELECT 1 AS x FROM favourites WHERE person_id=? AND teacher_id=?').bind(me.id, tid).first();
    if (has) { await db.prepare('DELETE FROM favourites WHERE person_id=? AND teacher_id=?').bind(me.id, tid).run(); return send({ ok: true, fav: false }, 200); }
    await db.prepare('INSERT INTO favourites(person_id,teacher_id) VALUES(?,?)').bind(me.id, tid).run();
    return send({ ok: true, fav: true }, 200);
  },

  /* In-class problem report: either participant can raise it during (or
     just after) a class. It is timestamped, microedu admin is alerted
     at once, and the record protects the student's refund right. */
  'POST /api/requests/problem': async (request, db, env) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    const b = await body(request);
    const r = await db.prepare('SELECT * FROM tuition_requests WHERE gid=?').bind(b.gid || '').first();
    if (!r) return send({ error: 'Request not found' }, 404);
    if (r.student_id !== me.id && r.teacher_id !== me.id) return send({ error: 'Only this class’s student and teacher can report a problem' }, 403);
    if (!['Confirm', 'Ongoing', 'Done'].includes(r.status)) return send({ error: 'Problems can be reported for a confirmed class' }, 400);
    const note = String(b.note || '').trim().slice(0, 500);
    await db.prepare('INSERT INTO class_problems(gid,person_id,note) VALUES(?,?,?)').bind(r.gid, me.id, note || null).run();
    await notify(db, 1, '🆘 Problem reported in class ' + r.subject + ' · ' + r.topic + ' (GID ' + r.gid + ') by ' + me.name + (note ? ': ' + note : ''), r.gid);
    await mailTo(db, 1, 'microedu class problem — ' + r.subject, 'Problem reported by ' + me.name + ' in class ' + r.subject + ' · ' + r.topic + ' (GID ' + r.gid + ')' + (note ? ': ' + note : ''), env);
    return send({ ok: true }, 200);
  },

  'POST /api/subscriptions': async (request, db) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    const b = await body(request);
    const months = [1, 3, 6, 12].includes(Number(b.months)) ? Number(b.months) : 1;
    const plan = PLANS[b.plan] !== undefined ? b.plan : Object.keys(PLANS)[0];
    const amount = PLANS[plan] * months;
    const info = await db.prepare("INSERT INTO subscriptions(person_id,plan,months,amount_bdt,status) VALUES(?,?,?,?,'Pending')")
      .bind(me.id, plan, months, amount).run();
    const subscription = await db.prepare('SELECT * FROM subscriptions WHERE id=?').bind(Number(info.meta.last_row_id)).first();
    return send({ subscription }, 201);
  },

  'POST /api/subscriptions/confirm': async (request, db) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    const b = await body(request);
    await db.prepare("UPDATE subscriptions SET status='Confirm' WHERE id=? AND person_id=?").bind(b.id, me.id).run();
    const subscription = await db.prepare('SELECT * FROM subscriptions WHERE id=?').bind(b.id).first();
    return send({ subscription }, 200);
  },

  'POST /api/requests': async (request, db, env) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    const b = await body(request);
    if (!b.teacher_id || !b.subject || !b.topic) return send({ error: 'teacher_id, subject and topic are required' }, 400);
    if (Number(b.teacher_id) === me.id) return send({ error: 'You cannot request yourself as teacher' }, 400);
    await sweepAutoRelease(db);
    const un = await unresolvedClass(db, me.id);
    if (un) return send({ error: unresolvedMsg(un), unresolved_gid: un.gid }, 403);
    const t = await db.prepare('SELECT * FROM registered_people WHERE id=?').bind(b.teacher_id).first();
    const cv = t ? await cvOf(db, t.id) : null;
    if (!t || !cv || !cv.teacher_ready) return send({ error: 'Teacher not found' }, 404);
    /* Teacher-card rules (user, 12 Dec 2026): a student learns with at
       most 3 teachers at a time — each selected teacher is one card/tab
       under the Student tab. A 4th teacher needs a tab deleted first.
       And a student never meets two teachers at the same time: class
       times cannot overlap, with the same or a different teacher. */
    const activeRows = (await db.prepare("SELECT teacher_id, class_start, hours FROM tuition_requests WHERE student_id=? AND status IN ('Pending','Confirm','Ongoing') AND COALESCE(hidden_student,0)=0").bind(me.id).all()).results;
    /* One task per teacher at a time (user, 12 Dec 2026): nobody
       requests the same teacher twice in a single period — after that
       task finishes (Done/cancelled/deleted), a new request can go. */
    if (activeRows.some(x => x.teacher_id === t.id)) {
      return send({ error: 'You already have a running task with this teacher. Finish or delete that task first — then you can send a new request.', duplicate_active: true }, 403);
    }
    const activeTeachers = [...new Set(activeRows.map(x => x.teacher_id))];
    if (!activeTeachers.includes(t.id) && activeTeachers.length >= 3) {
      return send({ error: 'You already have 3 teachers. Delete one teacher tab in your dashboard first, then select a new teacher.', teacher_limit: 3 }, 403);
    }
    const newStart = b.class_start ? Date.parse(b.class_start) : NaN;
    if (!Number.isNaN(newStart)) {
      const newHours = Number(b.hours) > 0 ? Number(b.hours) : 0.5;
      const newEnd = newStart + newHours * 3600 * 1000;
      for (const x of activeRows) {
        if (!x.class_start) continue;
        const s0 = Date.parse(x.class_start);
        if (Number.isNaN(s0)) continue;
        const e0 = s0 + (Number(x.hours) || 0.5) * 3600 * 1000;
        if (newStart < e0 && s0 < newEnd) {
          return send({ error: 'You already have a class at this time. A student cannot meet two teachers at the same time — please pick another time.', time_overlap: true }, 403);
        }
      }
    }
    const pricing = cv.pricing_type ? cv.pricing_type : 'hourly';
    let rate = Number(cv.rate_bdt_per_hour) || 0;
    if (pricing === 'hourly' && !rate) rate = 500;
    /* Default session: 30 minutes (user decision, 3 Dec 2026) — short
       sessions keep focus high and load low; longer stays selectable. */
    const hours = Number(b.hours) > 0 ? Number(b.hours) : 0.5;
    let amount = hours * rate;
    if (pricing === 'free') { rate = 0; amount = 0; }
    if (pricing === 'bidding') {
      const offer = Number(b.offer_amount) || 0;
      if (offer > 0) amount = offer;
    }
    /* Time bank payment: only with teachers who opted in, and only when
       the student holds enough time credit for the booked hours. */
    const payWith = b.pay_with === 'time' ? 'time' : 'money';
    if (payWith === 'time') {
      if (!cv.accepts_time_exchange) return send({ error: 'This teacher does not accept time exchange' }, 400);
      const need = Math.round(hours * 60);
      if (await timeBalance(db, me.id) < need) return send({ error: 'Not enough time credit for this class' }, 400);
      amount = 0;
    }
    const g = await newGid(db);
    /* Private Jitsi room with an unguessable random name. The room name is
       never shown anywhere — it is handed out only by /api/requests/join,
       inside the booked time window, to the booking's own student/teacher. */
    const link = 'https://meet.jit.si/microedu-' + randomHex(16);
    const info = await db.prepare("INSERT INTO tuition_requests(gid,student_id,teacher_id,level,subject,chapter,topic,hours,rate_bdt_per_hour,amount_bdt,available_time,status,class_link,class_start,pay_with) VALUES(?,?,?,?,?,?,?,?,?,?,?,'Pending',?,?,?)")
      .bind(g, me.id, t.id, b.level || null, b.subject, b.chapter || null, b.topic, hours, rate, amount, b.available_time || null, link, b.class_start || null, payWith).run();
    await db.prepare("INSERT INTO payments(gid,person_id,amount_bdt,status) VALUES(?,?,?,'Pending')").bind(g, me.id, amount).run();
    await notify(db, t.id, '📩 New request from ' + me.name + ' — ' + b.subject + ' · ' + b.topic, g);
    /* Email alert (2.1): new request → the teacher. No-op until Email
       Sending is set up; the bell above stays the record. */
    await mailTo(db, t.id, 'New request on microedu.com — ' + b.subject,
      'Hi ' + (t.name || 'teacher') + ',\n\n' + me.name + ' asked for help with ' + b.subject + ' — ' + b.topic + ' (' + hours + ' hour' + (hours > 1 ? 's' : '') + ').\n\nSign in to accept or decline it:\n' + SITE_URL + '/dashboard\n\n— microedu.com', env);
    const requestRow = await db.prepare('SELECT * FROM tuition_requests WHERE id=?').bind(Number(info.meta.last_row_id)).first();
    return send({ request: stripLink(requestRow) }, 201);
  },

  /* bKash advance payment: the student sends the money to microedu's
     bKash number and submits the TrxID here; microedu (admin) verifies it
     in /api/payments/verify, which is what sets Confirm + Held. */
  'POST /api/payments/submit': async (request, db) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    const b = await body(request);
    const r = await db.prepare('SELECT * FROM tuition_requests WHERE gid=?').bind(b.gid || '').first();
    if (!r || r.student_id !== me.id) return send({ error: 'Request not found' }, 404);
    if (r.teacher_response !== 'Accepted' || !['Pending', 'Confirm'].includes(r.status)) return send({ error: 'The teacher must accept first' }, 400);
    if (r.pay_with === 'time' || Number(r.amount_bdt) <= 0) return send({ error: 'This class needs no bKash payment' }, 400);
    const trxid = String(b.trxid || '').trim().toUpperCase();
    if (trxid.length < 6) return send({ error: 'Please enter the bKash transaction ID (TrxID)' }, 400);
    await db.prepare('UPDATE payments SET trxid=?, sender=?, rejected=0 WHERE gid=?').bind(trxid, String(b.sender || '').trim() || null, r.gid).run();
    /* Paying for this teacher = choosing them: the other teachers for the
       same help go inactive (on hold) for one day. */
    await holdSiblings(db, r);
    if (me.id !== 1) await notify(db, 1, '💳 ' + me.name + ' submitted a bKash payment (TrxID ' + trxid + ') — ' + r.subject + '. Please verify it.', r.gid);
    return send({ ok: true }, 200);
  },

  'GET /api/payments/to-verify': async (request, db) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    if (me.id !== 1) return send({ error: 'microedu admin only' }, 403);
    const rows = (await db.prepare("SELECT p.gid, p.amount_bdt, p.trxid, p.sender, p.created_at AS payment_at, t.subject, t.topic, s.name AS student_name, s.phone AS student_phone, s.mobile AS student_mobile, te.name AS teacher_name FROM payments p JOIN tuition_requests t ON t.gid=p.gid JOIN registered_people s ON s.id=t.student_id JOIN registered_people te ON te.id=t.teacher_id WHERE p.trxid IS NOT NULL AND p.verified=0 AND p.rejected=0 ORDER BY p.id ASC").all()).results;
    return send({ payments: rows }, 200);
  },




  'POST /api/payments/verify': async (request, db, env) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    if (me.id !== 1) return send({ error: 'microedu admin only' }, 403);
    const b = await body(request);
    const r = await db.prepare('SELECT * FROM tuition_requests WHERE gid=?').bind(b.gid || '').first();
    if (!r) return send({ error: 'Request not found' }, 404);
    if (b.ok) {
      await db.prepare("UPDATE payments SET verified=1, status='Confirm', escrow_status='Held' WHERE gid=?").bind(r.gid).run();
      await db.prepare("UPDATE tuition_requests SET status='Confirm' WHERE gid=? AND status='Pending'").bind(r.gid).run();
      await holdSiblings(db, r);
    } else {
      await db.prepare('UPDATE payments SET rejected=1, trxid=NULL, sender=NULL WHERE gid=?').bind(r.gid).run();
    }
    const stuV = await db.prepare('SELECT name FROM registered_people WHERE id=?').bind(r.student_id).first();
    const teaV = await db.prepare('SELECT name FROM registered_people WHERE id=?').bind(r.teacher_id).first();
    if (b.ok) {
      await notify(db, r.student_id, '✅ Your payment was verified — your class with ' + (teaV ? teaV.name : 'your teacher') + ' is confirmed (' + r.subject + ').', r.gid);
      await notify(db, r.teacher_id, '✅ Payment verified for your class with ' + (stuV ? stuV.name : 'your student') + ' (' + r.subject + ').', r.gid);
      /* Email alert (2.1): payment verified → student + teacher. */
      await mailTo(db, r.student_id, 'Payment verified — your microedu class is confirmed',
        'Hi ' + (stuV ? stuV.name : '') + ',\n\nYour payment for ' + r.subject + ' — ' + r.topic + ' was verified. Your class with ' + (teaV ? teaV.name : 'your teacher') + ' is confirmed.\n\nSee it in your dashboard:\n' + SITE_URL + '/dashboard#myReqCard\n\n— microedu.com', env);
      await mailTo(db, r.teacher_id, 'Payment verified for your microedu class',
        'Hi ' + (teaV ? teaV.name : '') + ',\n\nPayment was verified for your class with ' + (stuV ? stuV.name : 'your student') + ' (' + r.subject + ' — ' + r.topic + '). The money is held safely with microedu until the class is Done.\n\nSee it in your dashboard:\n' + SITE_URL + '/dashboard#reqToMeCard\n\n— microedu.com', env);
    } else {
      await notify(db, r.student_id, '⚠️ Your bKash payment could not be verified — please check the TrxID and submit again (' + r.subject + ').', r.gid);
    }
    return send({ ok: true }, 200);
  },

  'POST /api/payments/confirm': async (request, db) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    const b = await body(request);
    const r = await db.prepare('SELECT * FROM tuition_requests WHERE gid=?').bind(b.gid || '').first();
    if (!r) return send({ error: 'Request not found' }, 404);
    const next = b.status || 'Confirm';
    if (!['Confirm', 'Ongoing', 'Done'].includes(next)) return send({ error: 'status must be Confirm, Ongoing or Done' }, 400);
    /* Escrow rule: only the STUDENT of this class moves it forward —
       confirms payment (free/time), starts it, and marks it Done, which
       is what releases the held money to the teacher. The teacher can
       never release their own payment. */
    if (r.student_id !== me.id) return send({ error: 'Only the student of this class can do this' }, 403);
    /* The cycle: teacher accepts first, then the student confirms payment. */
    if (next === 'Confirm' && r.teacher_response !== 'Accepted') return send({ error: 'The teacher has not accepted this request yet' }, 400);
    /* Money classes are paid in advance by bKash and confirmed only when
       microedu verifies the TrxID — a direct Confirm would skip the real
       payment. Free classes and time-bank classes still confirm here. */
    if (next === 'Confirm' && r.pay_with !== 'time' && Number(r.amount_bdt) > 0) return send({ error: 'Pay by bKash first — microedu will verify your payment and confirm the class.' }, 400);
    /* Steps move forward in order only: Confirm from Pending, Ongoing
       from Confirm, Done from Confirm/Ongoing. A Done can never jump
       over payment, and a cancelled/refunded booking can never be
       marked Done (which would pay the teacher after a refund). */
    if (next === 'Confirm' && r.status !== 'Pending') return send({ error: 'This class is not waiting for payment confirmation' }, 400);
    if (next === 'Ongoing' && r.status !== 'Confirm') return send({ error: 'Confirm the class first, then start it' }, 400);
    if (next === 'Done' && !['Confirm', 'Ongoing'].includes(r.status)) return send({ error: 'This class cannot be marked Done now' }, 400);
    if (next === 'Done' && r.pay_with !== 'time' && Number(r.amount_bdt) > 0) {
      const pay = await db.prepare('SELECT verified, escrow_status FROM payments WHERE gid=? ORDER BY id DESC LIMIT 1').bind(r.gid).first();
      if (!pay || !pay.verified || pay.escrow_status !== 'Held') return send({ error: 'Payment not verified yet — the class cannot be marked Done before microedu verifies the bKash payment' }, 400);
    }
    if (next === 'Done') {
      await settleDone(db, r, false);
    } else {
      await db.prepare('UPDATE tuition_requests SET status=? WHERE gid=?').bind(next, r.gid).run();
    }
    if (next === 'Confirm') { await db.prepare("UPDATE payments SET status='Confirm', escrow_status='Held' WHERE gid=?").bind(r.gid).run(); await holdSiblings(db, r); }
    const updated = await db.prepare('SELECT * FROM tuition_requests WHERE gid=?').bind(r.gid).first();
    return send({ request: stripLink(updated) }, 200);
  },

  /* The teacher answers a request from their own dashboard ("Requests to
     me"): Accept = willing to give the service, Decline = not willing
     (the booking is cancelled). Only while the request is Pending. The
     student sees the answer in their dashboard. */
  'POST /api/requests/respond': async (request, db, env) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    const b = await body(request);
    const r = await db.prepare('SELECT * FROM tuition_requests WHERE gid=?').bind(b.gid || '').first();
    if (!r) return send({ error: 'Request not found' }, 404);
    if (r.teacher_id !== me.id) return send({ error: 'Only the teacher of this request can answer it' }, 403);
    if (r.status !== 'Pending') return send({ error: 'This request is no longer waiting for an answer' }, 400);
    if (r.teacher_response === 'Accepted' || r.teacher_response === 'Declined') return send({ error: 'You have already answered this request' }, 400);
    if (onHold(r)) return send({ error: 'This request is on hold for a day — the student is trying another teacher for this help first' }, 400);
    if (!['Accepted', 'Declined'].includes(b.response)) return send({ error: 'response must be Accepted or Declined' }, 400);
    if (b.response === 'Declined') {
      await db.prepare("UPDATE tuition_requests SET teacher_response='Declined', status='Cancelled', responded_at=datetime('now') WHERE gid=?").bind(r.gid).run();
    } else {
      await db.prepare("UPDATE tuition_requests SET teacher_response='Accepted', responded_at=datetime('now') WHERE gid=?").bind(r.gid).run();
    }
    await notify(db, r.student_id, b.response === 'Accepted'
      ? '✅ ' + me.name + ' accepted your request — ' + r.subject + ' · ' + r.topic + '. You can now pay in My Requests.'
      : '❌ ' + me.name + ' declined your request — ' + r.subject + ' · ' + r.topic + '.', r.gid);
    /* Email alert (2.1): teacher accepts → the student. (A decline is
       bell-only — the student picks another teacher from the dashboard.) */
    if (b.response === 'Accepted') {
      const stu = await db.prepare('SELECT name FROM registered_people WHERE id=?').bind(r.student_id).first();
      await mailTo(db, r.student_id, me.name + ' accepted your microedu request — ' + r.subject,
        'Hi ' + (stu ? stu.name : '') + ',\n\n' + me.name + ' accepted your request for ' + r.subject + ' — ' + r.topic + '. You can now pay in My Requests.\n\nSign in to pay:\n' + SITE_URL + '/dashboard#myReqCard\n\n— microedu.com', env);
    }
    const updated = await db.prepare('SELECT * FROM tuition_requests WHERE gid=?').bind(r.gid).first();
    return send({ request: stripLink(updated) }, 200);
  },

  /* Secure join: the link itself is returned only to this booking's own
     student or teacher, only once the class is confirmed, and only inside
     the booked time window. It is never listed anywhere. */


  'POST /api/requests/join': async (request, db) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    const b = await body(request);
    const r = await db.prepare('SELECT * FROM tuition_requests WHERE gid=?').bind(b.gid || '').first();
    if (!r) return send({ error: 'Request not found' }, 404);
    if (r.student_id !== me.id && r.teacher_id !== me.id) return send({ error: 'Only this class\u2019s student and teacher can join it' }, 403);
    if (!['Confirm', 'Ongoing'].includes(r.status)) return send({ error: 'Class is not confirmed yet' }, 403);
    await sweepAutoRelease(db);
    /* Completion gate: a student with a finished-but-unclosed session
       cannot attend other classes until they mark Done or refund with a
       reason. Joining that same class follows the normal window rules
       (an approved extension reopens it). */
    if (r.student_id === me.id) {
      const un = await unresolvedClass(db, me.id);
      if (un && un.gid !== r.gid) return send({ error: unresolvedMsg(un), reason: 'unresolved', unresolved_gid: un.gid }, 403);
    }
    /* Advance payment rule: a money class cannot start until microedu has
       verified the student's bKash payment. */
    if (r.pay_with !== 'time' && Number(r.amount_bdt) > 0) {
      const pay = await db.prepare('SELECT verified FROM payments WHERE gid=? ORDER BY id DESC LIMIT 1').bind(r.gid).first();
      if (!pay || !pay.verified) return send({ error: 'Payment not verified yet — the student pays by bKash first and microedu verifies it' }, 403);
    }
    const w = joinWindow(r);
    if (!w.ok) return send({ error: w.reason === 'too_early' ? 'Too early \u2014 the class link opens 10 minutes before class time' : 'This class time is over \u2014 ask microedu for an extension', reason: w.reason }, 403);
    try {
      const daily = await dailyJoin(db, me, r, w.closes_at);
      if (daily) return send({ provider: 'daily', class_link: daily, closes_at: w.closes_at || null }, 200);
    } catch (e) { /* fall back to Jitsi */ }
    return send({ provider: 'jitsi', class_link: r.class_link, closes_at: w.closes_at || null }, 200);
  },

  /* Extra time: a participant asks, microedu (site owner, member #1) approves. */
  'POST /api/requests/extend': async (request, db) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    const b = await body(request);
    const r = await db.prepare('SELECT * FROM tuition_requests WHERE gid=?').bind(b.gid || '').first();
    if (!r) return send({ error: 'Request not found' }, 404);
    if (r.student_id !== me.id && r.teacher_id !== me.id) return send({ error: 'Only this class\u2019s student and teacher can ask for more time' }, 403);
    /* Extra time only makes sense for a live, confirmed class. */
    if (!['Confirm', 'Ongoing'].includes(r.status)) return send({ error: 'Only a confirmed class can ask for more time' }, 400);
    const mins = [15, 30, 60].includes(Number(b.minutes)) ? Number(b.minutes) : 30;
    await db.prepare("UPDATE tuition_requests SET extension_status='Requested', extension_minutes=? WHERE gid=?").bind(mins, r.gid).run();
    const updated = await db.prepare('SELECT * FROM tuition_requests WHERE gid=?').bind(r.gid).first();
    return send({ request: stripLink(updated) }, 200);
  },

  'GET /api/admin/video': async (request, db) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    if (me.id !== 1) return send({ error: 'microedu admin only' }, 403);
    const row = await db.prepare("SELECT value FROM settings WHERE key='daily_api_key'").first().catch(() => null);
    return send({ daily_set: !!(row && row.value), hint: row && row.value ? '…' + String(row.value).slice(-4) : '' }, 200);
  },
  'POST /api/admin/video': async (request, db) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    if (me.id !== 1) return send({ error: 'microedu admin only' }, 403);
    const b = await body(request);
    const key = String(b.key || '').trim();
    await db.prepare('CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT)').run();
    if (key) {
      const test = await fetch('https://api.daily.co/v1/rooms?limit=1', { headers: { Authorization: 'Bearer ' + key } });
      if (!test.ok) return send({ error: 'Daily rejected this key — check and paste again' }, 400);
      await db.prepare("INSERT INTO settings (key, value) VALUES ('daily_api_key', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").bind(key).run();
    } else {
      await db.prepare("DELETE FROM settings WHERE key='daily_api_key'").run();
    }
    return send({ ok: true, daily_set: !!key }, 200);
  },

  'GET /api/extensions': async (request, db) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    if (me.id !== 1) return send({ error: 'microedu admin only' }, 403);
    const rows = (await db.prepare("SELECT * FROM tuition_requests WHERE extension_status='Requested' ORDER BY id DESC").all()).results;
    return send({ extensions: rows.map(stripLink) }, 200);
  },

  'POST /api/requests/extend/approve': async (request, db) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    if (me.id !== 1) return send({ error: 'microedu admin only' }, 403);
    const b = await body(request);
    const r = await db.prepare('SELECT * FROM tuition_requests WHERE gid=?').bind(b.gid || '').first();
    if (!r) return send({ error: 'Request not found' }, 404);
    await db.prepare("UPDATE tuition_requests SET extension_status='Approved', resolve_reminded1=0, resolve_reminded5=0 WHERE gid=? AND extension_status='Requested'").bind(r.gid).run();
    const updated = await db.prepare('SELECT * FROM tuition_requests WHERE gid=?').bind(r.gid).first();
    return send({ request: stripLink(updated) }, 200);
  },

  /* Escrow refund: money still held with microedu goes back to the student
     in full, and the booking is cancelled. Only before the class is Done. */
  'POST /api/payments/refund': async (request, db) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    const b = await body(request);
    const r = await db.prepare('SELECT * FROM tuition_requests WHERE gid=?').bind(b.gid || '').first();
    if (!r) return send({ error: 'Request not found' }, 404);
    if (r.student_id !== me.id && me.id !== 1) return send({ error: 'Only the student of this class (or microedu) can refund it' }, 403);
    if (r.status === 'Done') return send({ error: 'Class already done \u2014 the money has been released to the teacher' }, 400);
    /* A student refund must carry a reason — microedu and the teacher
       both see it, so problems stay visible and fair. */
    const reason = String(b.reason || '').trim();
    if (me.id !== 1 && reason.length < 5) return send({ error: 'Please write the reason for the refund (a short line is enough)' }, 400);
    const pay = await db.prepare('SELECT * FROM payments WHERE gid=? ORDER BY id DESC LIMIT 1').bind(r.gid).first();
    if (!pay || pay.escrow_status !== 'Held') return send({ error: 'Only money held with microedu can be refunded' }, 400);
    await db.prepare("UPDATE payments SET escrow_status='Refunded', refund_reason=? WHERE gid=?").bind(reason || null, r.gid).run();
    await db.prepare("UPDATE tuition_requests SET status='Cancelled' WHERE gid=?").bind(r.gid).run();
    /* The teacher hears about it too — their class is cancelled and the
       held money went back to the student. */
    await notify(db, r.teacher_id, '↩️ The held payment for your class (' + r.subject + ' · ' + r.topic + ') was refunded to the student and the booking is cancelled.' + (reason ? ' Reason: ' + reason : ''), r.gid);
    if (me.id !== 1) await notify(db, 1, '↩️ A student refunded a class (' + r.subject + ' · ' + r.topic + ', GID ' + r.gid + '). Reason: ' + reason, r.gid);
    /* Issue raised against the chosen teacher: the other teachers for this
       help become active again immediately. */
    await clearSiblingHolds(db, r);
    const updated = await db.prepare('SELECT * FROM tuition_requests WHERE gid=?').bind(r.gid).first();
    return send({ request: stripLink(updated), refunded: true }, 200);
  },

  /* Student withdraws a request that is still Pending (not yet paid and
     confirmed). Held money goes through Refund instead; finished classes
     can be removed from view with /hide. */
  'POST /api/requests/cancel': async (request, db) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    const b = await body(request);
    const r = await db.prepare('SELECT * FROM tuition_requests WHERE gid=?').bind(b.gid || '').first();
    if (!r) return send({ error: 'Request not found' }, 404);
    if (r.student_id !== me.id) return send({ error: 'Only the student who sent this request can cancel it' }, 403);
    if (r.status === 'Done') return send({ error: 'This class is already done — you can remove it from your dashboard instead' }, 400);
    if (r.status === 'Cancelled') return send({ error: 'This request is already cancelled' }, 400);
    const pay = await db.prepare('SELECT * FROM payments WHERE gid=? ORDER BY id DESC LIMIT 1').bind(r.gid).first();
    if (pay && pay.escrow_status === 'Held') return send({ error: 'Your payment is held with microedu — use Refund to get it back and cancel the booking' }, 400);
    if (pay && pay.trxid && !Number(pay.rejected) && !Number(pay.verified)) return send({ error: 'Your bKash payment is being verified — wait for the result, or ask microedu to cancel it' }, 400);
    await db.prepare("UPDATE tuition_requests SET status='Cancelled' WHERE gid=?").bind(r.gid).run();
    await notify(db, r.teacher_id, '✖ The student cancelled this request (' + r.subject + ' · ' + r.topic + ').', r.gid);
    await clearSiblingHolds(db, r);
    const updated = await db.prepare('SELECT * FROM tuition_requests WHERE gid=?').bind(r.gid).first();
    return send({ request: stripLink(updated), cancelled: true }, 200);
  },

  /* Remove a finished (Done/Cancelled) card from the member's own
     dashboard. The record itself stays — microedu keeps it for wallet
     and rating history; only this member's view hides it. */
  /* Delete one task at any moment — student or teacher, any status.
     Live bookings cancel (held money refunded); finished classes are
     hidden from the deleter's dashboard. */
  'POST /api/requests/delete': async (request, db) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    const b = await body(request);
    const r = await db.prepare('SELECT * FROM tuition_requests WHERE gid=?').bind(b.gid || '').first();
    if (!r) return send({ error: 'Request not found' }, 404);
    if (r.student_id !== me.id && r.teacher_id !== me.id && me.id !== 1) return send({ error: 'This task is not yours' }, 403);
    const out = await deleteTask(db, me.id === 1 && r.student_id !== 1 && r.teacher_id !== 1 ? { id: r.student_id, name: me.name } : me, r, String(b.reason || '').trim());
    return send({ ok: true, ...out }, 200);
  },

  /* Delete a whole teacher/student tab: every task with that person is
     removed from the deleter's dashboard; live bookings cancel with
     refund. Frees one of the student's 3 teacher cards. */
  'POST /api/engagements/delete': async (request, db) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    const b = await body(request);
    const otherId = Number(b.counterpart_id) || 0;
    const asTeacher = b.as === 'teacher';
    if (!otherId || otherId === me.id) return send({ error: 'counterpart_id required' }, 400);
    const rows = (await db.prepare(asTeacher
      ? 'SELECT * FROM tuition_requests WHERE teacher_id=? AND student_id=?'
      : 'SELECT * FROM tuition_requests WHERE student_id=? AND teacher_id=?').bind(me.id, otherId).all()).results;
    if (!rows.length) return send({ error: 'No tasks with this person' }, 404);
    let cancelled = 0, refunded = 0;
    for (const r of rows) {
      const out = await deleteTask(db, me, r, String(b.reason || '').trim());
      if (out.cancelled) cancelled++;
      if (out.refunded) refunded++;
    }
    return send({ ok: true, tasks: rows.length, cancelled, refunded }, 200);
  },

  'POST /api/requests/hide': async (request, db) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    const b = await body(request);
    const r = await db.prepare('SELECT * FROM tuition_requests WHERE gid=?').bind(b.gid || '').first();
    if (!r) return send({ error: 'Request not found' }, 404);
    if (r.student_id !== me.id && r.teacher_id !== me.id) return send({ error: 'This request is not yours' }, 403);
    if (!['Done', 'Cancelled'].includes(r.status)) return send({ error: 'Only finished classes can be removed — cancel a pending request first' }, 400);
    const col = r.student_id === me.id ? 'hidden_student' : 'hidden_teacher';
    await db.prepare('UPDATE tuition_requests SET ' + col + '=1 WHERE gid=?').bind(r.gid).run();
    return send({ ok: true, hidden: true }, 200);
  },

  'POST /api/requests/hide-finished': async (request, db) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    await db.prepare("UPDATE tuition_requests SET hidden_student=1 WHERE student_id=? AND status IN ('Done','Cancelled')").bind(me.id).run();
    await db.prepare("UPDATE tuition_requests SET hidden_teacher=1 WHERE teacher_id=? AND status IN ('Done','Cancelled')").bind(me.id).run();
    return send({ ok: true }, 200);
  },

  'GET /api/wallet': async (request, db) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    const entries = (await db.prepare('SELECT * FROM wallet_entries WHERE person_id=? ORDER BY id DESC').bind(me.id).all()).results;
    return send({ balance: await walletBalance(db, me.id), entries }, 200);
  },

  'POST /api/wallet/withdraw': async (request, db) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    const b = await body(request);
    const amt = Number(b.amount) || 0;
    if (amt <= 0) return send({ error: 'Amount must be positive' }, 400);
    if (amt > await walletBalance(db, me.id)) return send({ error: 'Insufficient wallet balance' }, 400);
    await db.prepare("INSERT INTO wallet_entries(person_id,gid,topic,amount_bdt,kind) VALUES(?,NULL,'Withdraw',?,'withdraw')").bind(me.id, -amt).run();
    return send({ balance: await walletBalance(db, me.id) }, 200);
  },

  /* Email subscription list: paid plans are paused, so the Subscription
     page only collects an email address. Anyone may join; the admin sees
     the list (with member details when the email belongs to a member). */
  'POST /api/subscribe': async (request, db) => {
    const b = await body(request);
    const email = String(b.email || '').trim().toLowerCase();
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return send({ error: 'Please enter a valid email address' }, 400);
    const ex = await db.prepare('SELECT id FROM subscribers WHERE email=?').bind(email).first();
    if (ex) return send({ ok: true, already: true });
    await db.prepare('INSERT INTO subscribers(email) VALUES(?)').bind(email).run();
    return send({ ok: true }, 201);
  },

  'GET /api/subscribers': async (request, db) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    if (me.id !== 1) return send({ error: 'microedu admin only' }, 403);
    const rows = (await db.prepare('SELECT s.id, s.email, s.created_at, p.id AS member_id, p.name AS member_name FROM subscribers s LEFT JOIN registered_people p ON lower(p.email)=s.email ORDER BY s.id DESC').all()).results;
    return send({ subscribers: rows });
  },

  /* The member's own stored notifications (bell panel). They stay until
     the member deletes them — one by one, or all at once. */
  'GET /api/notifications': async (request, db) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    const rows = (await db.prepare('SELECT id, text, gid, is_read, created_at FROM notifications WHERE person_id=? ORDER BY id DESC LIMIT 40').bind(me.id).all()).results;
    const u = await db.prepare('SELECT COUNT(*) AS n FROM notifications WHERE person_id=? AND is_read=0').bind(me.id).first();
    return send({ notifications: rows, unread: u ? u.n : 0 });
  },

  'POST /api/notifications/read': async (request, db) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    await db.prepare('UPDATE notifications SET is_read=1 WHERE person_id=?').bind(me.id).run();
    return send({ ok: true });
  },

  'POST /api/notifications/delete': async (request, db) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    const b = await body(request);
    await db.prepare('DELETE FROM notifications WHERE id=? AND person_id=?').bind(Number(b.id) || 0, me.id).run();
    return send({ ok: true });
  },

  'POST /api/notifications/clear': async (request, db) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    await db.prepare('DELETE FROM notifications WHERE person_id=?').bind(me.id).run();
    return send({ ok: true });
  },

  /* One rating per member per class (2.2): rating the same class again
     replaces the earlier rating instead of adding a second row, so the
     averages in 1.5 stay honest. */
  'POST /api/feedback': async (request, db) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    const b = await body(request);
    const ranking = b.ranking ? Number(b.ranking) : null;
    if (ranking !== null && (ranking < 1 || ranking > 5)) return send({ error: 'Ranking must be 1 to 5 stars' }, 400);
    /* A rating tied to a class (gid) is the class student's verdict after
       the class is Done — nobody else can rate it, and a class that does
       not exist cannot be rated. General feedback without a gid (the
       site feedback form) stays open to any signed-in member. */
    if (b.gid) {
      const r = await db.prepare('SELECT * FROM tuition_requests WHERE gid=?').bind(b.gid).first();
      if (!r) return send({ error: 'Class not found' }, 404);
      if (r.student_id !== me.id) return send({ error: 'Only the student of this class can rate it' }, 403);
      if (r.status !== 'Done') return send({ error: 'You can rate this class after it is done' }, 400);
    }
    const existing = b.gid ? await db.prepare('SELECT * FROM feedback_evaluation WHERE person_id=? AND gid=?').bind(me.id, b.gid).first() : null;
    if (existing) {
      await db.prepare('UPDATE feedback_evaluation SET comment=?, ranking=?, complain=? WHERE id=?').bind(b.comment || null, ranking, b.complain || null, existing.id).run();
      return send({ feedback: await db.prepare('SELECT * FROM feedback_evaluation WHERE id=?').bind(existing.id).first() }, 200);
    }
    const info = await db.prepare('INSERT INTO feedback_evaluation(person_id,gid,comment,ranking,complain) VALUES(?,?,?,?,?)')
      .bind(me.id, b.gid || null, b.comment || null, ranking, b.complain || null).run();
    const feedback = await db.prepare('SELECT * FROM feedback_evaluation WHERE id=?').bind(Number(info.meta.last_row_id)).first();
    return send({ feedback }, 201);
  },

  /* A teacher's own completed classes + average stars (2.2), shown under
     the As Teacher view in the dashboard. */
  'GET /api/my-rating': async (request, db) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    return send(await teacherStats(db, me.id), 200);
  },

  /* Teacher suggestions for a help request: match the learner's words
     (subject, topic, chapter, level) against each teacher's subjects,
     speciality and expertise; best matches first, then lower rate. */
  'GET /api/suggest': async (request, db) => {
    /* Suggestions are for signed-in learners (the I Need Help flow signs
       visitors in first), and cards never carry contact details. */
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    const q = new URL(request.url).searchParams;
    const words = [...new Set(((q.get('subject') || '') + ' ' + (q.get('topic') || '') + ' ' + (q.get('chapter') || '')).toLowerCase().split(/[^a-z0-9\u0980-\u09FF]+/).filter(w => w.length >= 3))];
    const level = (q.get('level') || '').toLowerCase().trim();
    const rows = (await db.prepare('SELECT p.* FROM registered_people p JOIN cv_details c ON c.person_id=p.id WHERE c.teacher_ready=1 ORDER BY p.id').all()).results;
    const favSet = new Set(((await db.prepare('SELECT teacher_id FROM favourites WHERE person_id=?').bind(me.id).all()).results || []).map(x => x.teacher_id));
    const scored = [];
    for (const p of rows) {
      const cv = await cvOf(db, p.id);
      const hay = ((cv.subjects || '') + ' ' + (cv.speciality || '') + ' ' + (cv.expertise_time || '') + ' ' + (cv.profession || '')).toLowerCase();
      const matched = words.filter(w => hay.includes(w));
      let score = matched.length;
      if (level && (cv.level || '').toLowerCase().includes(level)) score += 2;
      scored.push({ ...pubCard(p), cv, match_score: score, matched, ...(await teacherStats(db, p.id)), completeness: completeness(p, cv), fav: favSet.has(p.id) });
    }
    scored.sort((a, b) => b.match_score - a.match_score || (Number(a.cv.rate_bdt_per_hour) || 0) - (Number(b.cv.rate_bdt_per_hour) || 0));
    return send({ teachers: scored.slice(0, 6) }, 200);
  },

  /* No member-to-member messaging by design: learners send a request to
     microedu, microedu finalizes it from both sides, and only then is the
     meeting organized. Contact happens through the request flow only. */

  /* Time bank: balance and history for the signed-in member. */
  'GET /api/timebank': async (request, db) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    const entries = (await db.prepare('SELECT * FROM time_entries WHERE person_id=? ORDER BY id DESC').bind(me.id).all()).results;
    return send({ balance_minutes: await timeBalance(db, me.id), entries }, 200);
  },

  'GET /api/my-requests': async (request, db, env) => {
    const me = await auth(request, db); if (!me) return send({ error: 'Sign in required' }, 401);
    await sweepStale(db);
    await sweepAutoRelease(db);
    await sweepRemindSoon(db, env);
    const enrich = async rows => {
      const out = [];
      for (const r of rows) {
        const pay = await db.prepare('SELECT escrow_status, status, trxid, sender, verified, rejected FROM payments WHERE gid=? ORDER BY id DESC LIMIT 1').bind(r.gid).first();
        const sn = await db.prepare('SELECT name, photo_mode FROM registered_people WHERE id=?').bind(r.student_id).first();
        const tn = await db.prepare('SELECT name, photo_mode FROM registered_people WHERE id=?').bind(r.teacher_id).first();
        /* Anonymous members stay anonymous inside requests too: the other
           side sees only "Anonymous student/teacher". The member themself
           and microedu (admin, id 1) still see the real name. */
        const shownName = (row, pid, label) => (!row ? null : (row.photo_mode === 'anonymous' && me.id !== pid && me.id !== 1 ? label : row.name));
        /* The student's own rating for this class (2.2) — null when the
           class has not been rated yet, so the card can offer the stars. */
        const fb = await db.prepare('SELECT ranking, comment FROM feedback_evaluation WHERE person_id=? AND gid=? ORDER BY id DESC LIMIT 1').bind(me.id, r.gid).first();
        out.push({ ...stripLink(r), escrow_status: pay ? pay.escrow_status : 'Awaiting payment', pay_status: pay ? pay.status : null, trxid: pay ? pay.trxid : null, sender: pay ? pay.sender : null, verified: pay ? pay.verified : 0, rejected: pay ? pay.rejected : 0, student_name: shownName(sn, r.student_id, 'Anonymous student'), teacher_name: shownName(tn, r.teacher_id, 'Anonymous teacher'), my_rating: fb ? fb.ranking : null, my_rating_comment: fb ? fb.comment : null });
      }
      return out;
    };
    const asStudent = await enrich((await db.prepare('SELECT * FROM tuition_requests WHERE student_id=? AND COALESCE(hidden_student,0)=0 ORDER BY id DESC').bind(me.id).all()).results);
    const asTeacher = await enrich((await db.prepare('SELECT * FROM tuition_requests WHERE teacher_id=? AND COALESCE(hidden_teacher,0)=0 ORDER BY id DESC').bind(me.id).all()).results);
    const un = await unresolvedClass(db, me.id);
    return send({ asStudent, asTeacher, unresolved_gid: un ? un.gid : null }, 200);
  },
};

/* ---------- entry point ---------- */

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const key = request.method + ' ' + url.pathname;
    // Lazy auto-init: on any API call other than init-db itself, make sure
    // the tables exist before handling. If the check throws unexpectedly,
    // proceed with normal handling and let the handler surface any error.
    if (url.pathname.startsWith('/api/') && key !== 'GET /api/init-db' && key !== 'POST /api/init-db') {
      try { await ensureDb(env.DB); } catch { /* proceed with normal handling */ }
    }
    if (routes[key]) {
      try { return await routes[key](request, env.DB, env); }
      catch (e) { return send({ error: e.message }, 500); }
    }
    if (url.pathname.startsWith('/api/')) return send({ error: 'Not found' }, 404);
    // Static frontend (public/) via the Workers Assets binding.
    if (env.ASSETS) return env.ASSETS.fetch(request);
    return new Response('microedu.com — API is running. Static assets are served via the ASSETS binding (see wrangler.toml / docs/CLOUDFLARE.md).', {
      status: 200, headers: { 'Content-Type': 'text/plain' },
    });
  },
  /* Scheduled housekeeping (Cron Trigger, every 5 minutes): class
     reminders, auto-release and stale-request closing run on time even
     when nobody has the site open. */
  async scheduled(event, env, ctx) {
    try { await ensureDb(env.DB); } catch { /* proceed */ }
    await sweepStale(env.DB);
    await sweepAutoRelease(env.DB);
    await sweepRemindSoon(env.DB, env);
  },
};
