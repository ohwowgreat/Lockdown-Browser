import express from 'express'
import { createServer } from 'http'
import { Server } from 'socket.io'
import Database from 'better-sqlite3'
import { v4 as uuid } from 'uuid'
import path from 'path'
import { fileURLToPath } from 'url'
import multer from 'multer'
import fs from 'fs'
import { configureAuth, teacherFromToken, requireAuth, requireAdmin } from './auth.js'
import { seedAdmin, setupAccounts } from './accounts.js'
import { applyRestore, setupBackups } from './backup.js'
import { limitPasteText } from '../shared/pasteText.js'
import { normalizeStudentName } from '../shared/studentName.js'
import { gradeAnswer, parsePoints, questionPoints, scoreSubmission } from '../shared/grading.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const app = express()
app.set('trust proxy', true)  // so req.ip reflects X-Forwarded-For behind a proxy
const httpServer = createServer(app)
const io = new Server(httpServer, { cors: { origin: '*' } })

// Socket rooms. Students share one room per session and only ever receive
// pause_state from it. Everything the monitor shows (joins, violations, notes,
// keystrokes, submissions) goes to a teacher-only room, which a socket may
// join only with a valid teacher token for an exam that teacher owns.
const studentRoom = id => `session:${id}`
const teacherRoom = id => `session:${id}:teachers`
// Every live feed a teacher has open.
const accountRoom = id => `teacher:${id}`
// All of one student's connections: normally one, briefly two on a reload.
const ownRoom = (id, name) => `session:${id}:student:${name}`
const isConnected = (id, name) => io.sockets.adapter.rooms.has(ownRoom(id, name))

app.use(express.json({ limit: '10mb' }))

// Best-effort client IP from a socket handshake (honours X-Forwarded-For).
function socketIp(socket) {
  const fwd = socket.handshake.headers['x-forwarded-for']
  return (fwd ? fwd.split(',')[0].trim() : socket.handshake.address) || null
}

// --- Uploads ---
const uploadsDir = process.env.UPLOADS_PATH || path.join(__dirname, '../uploads')
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true })
// Files a teacher may attach to a question. The stored extension comes from
// the declared type, never from the uploaded filename, so nothing uploaded can
// be served back from this origin as HTML or script.
const ALLOWED_UPLOADS = {
  'image/jpeg':      { kind: 'image', ext: '.jpg' },
  'image/png':       { kind: 'image', ext: '.png' },
  'image/gif':       { kind: 'image', ext: '.gif' },
  'image/webp':      { kind: 'image', ext: '.webp' },
  'application/pdf': { kind: 'pdf',   ext: '.pdf' },
}
const MAX_UPLOAD_MB = 20
const storage = multer.diskStorage({
  destination: uploadsDir,
  filename: (req, file, cb) => cb(null, `${uuid()}${ALLOWED_UPLOADS[file.mimetype]?.ext || ''}`)
})
const upload = multer({
  storage,
  limits: { fileSize: MAX_UPLOAD_MB * 1024 * 1024, files: 1 },
  fileFilter: (req, file, cb) => {
    if (ALLOWED_UPLOADS[file.mimetype]) return cb(null, true)
    cb(new Error('Only images (JPEG, PNG, GIF, WebP) and PDF files can be attached'))
  },
})
app.use('/uploads', express.static(uploadsDir))

// --- DB ---
const dbPath = process.env.DB_PATH || path.join(__dirname, 'examlock.db')
applyRestore(dbPath)
const db = new Database(dbPath)
db.exec(`
  CREATE TABLE IF NOT EXISTS teachers (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    password_hash TEXT NOT NULL,
    is_admin INTEGER DEFAULT 0,
    is_suspended INTEGER DEFAULT 0,
    password_version INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER DEFAULT (unixepoch())
  );
  CREATE TABLE IF NOT EXISTS exams (
    id TEXT PRIMARY KEY,
    teacher_id TEXT,
    title TEXT NOT NULL,
    questions TEXT NOT NULL,
    time_limit INTEGER DEFAULT 0,
    code TEXT UNIQUE NOT NULL,
    active_session_id TEXT,
    is_active INTEGER DEFAULT 0,
    created_at INTEGER DEFAULT (unixepoch())
  );
  CREATE TABLE IF NOT EXISTS account_links (
    id TEXT PRIMARY KEY,
    kind TEXT NOT NULL,
    teacher_id TEXT,
    note TEXT,
    created_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS _migrations (id INTEGER PRIMARY KEY);
  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    exam_id TEXT NOT NULL,
    started_at INTEGER,
    ended_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS submissions (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    student_name TEXT NOT NULL,
    answers TEXT NOT NULL,
    violations INTEGER DEFAULT 0,
    submitted_at INTEGER DEFAULT (unixepoch())
  );
  CREATE TABLE IF NOT EXISTS events (
    id TEXT PRIMARY KEY,
    session_id TEXT NOT NULL,
    student_name TEXT NOT NULL,
    type TEXT NOT NULL,
    detail TEXT,
    paste_text TEXT,
    at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS session_students (
    session_id TEXT NOT NULL,
    student_name TEXT NOT NULL,
    student_key TEXT NOT NULL,
    joined_at INTEGER NOT NULL,
    deadline_at INTEGER,
    has_connected INTEGER DEFAULT 0,
    draft TEXT,
    draft_at INTEGER,
    released INTEGER DEFAULT 0,
    PRIMARY KEY (session_id, student_name)
  );
`)

// Safe migrations
try { db.exec(`ALTER TABLE exams ADD COLUMN active_session_id TEXT`) } catch (_) {}
try { db.exec(`ALTER TABLE exams ADD COLUMN is_active INTEGER DEFAULT 0`) } catch (_) {}
try { db.exec(`ALTER TABLE exams ADD COLUMN teacher_id TEXT`) } catch (_) {}
try { db.exec(`ALTER TABLE exams ADD COLUMN settings TEXT`) } catch (_) {}
try { db.exec(`ALTER TABLE teachers ADD COLUMN is_admin INTEGER DEFAULT 0`) } catch (_) {}
try { db.exec(`ALTER TABLE teachers ADD COLUMN is_suspended INTEGER DEFAULT 0`) } catch (_) {}
try { db.exec(`ALTER TABLE teachers ADD COLUMN password_version INTEGER NOT NULL DEFAULT 0`) } catch (_) {}
try { db.exec(`ALTER TABLE submissions ADD COLUMN ip TEXT`) } catch (_) {}
try { db.exec(`ALTER TABLE exams ADD COLUMN is_archived INTEGER DEFAULT 0`) } catch (_) {}
try { db.exec(`ALTER TABLE events ADD COLUMN paste_text TEXT`) } catch (_) {}
try { db.exec(`ALTER TABLE submissions ADD COLUMN late TEXT`) } catch (_) {}
try { db.exec(`ALTER TABLE session_students ADD COLUMN deadline_at INTEGER`) } catch (_) {}
try { db.exec(`ALTER TABLE session_students ADD COLUMN has_connected INTEGER DEFAULT 0`) } catch (_) {}
try { db.exec(`ALTER TABLE session_students ADD COLUMN draft TEXT`) } catch (_) {}
try { db.exec(`ALTER TABLE session_students ADD COLUMN draft_at INTEGER`) } catch (_) {}
try { db.exec(`ALTER TABLE session_students ADD COLUMN released INTEGER DEFAULT 0`) } catch (_) {}
try { db.exec(`ALTER TABLE submissions ADD COLUMN from_draft INTEGER DEFAULT 0`) } catch (_) {}
// Points the teacher gave: {question id: {points, max}}, see shared/grading.js.
try { db.exec(`ALTER TABLE submissions ADD COLUMN grades TEXT`) } catch (_) {}
db.exec(`CREATE INDEX IF NOT EXISTS events_by_student ON events (session_id, student_name)`)
// One submission per student per session. Best effort: on a legacy database
// that already holds duplicates the index cannot be built, and the submission
// handler below still refuses new duplicates.
try { db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS submissions_one_per_student ON submissions (session_id, student_name)`) } catch (_) {}

// One-time cleanup (migration 1). Deleting an exam used to leave its sittings
// and everything students did in them behind, out of reach but still stored.
// Removes only records whose exam no longer exists. Runs once per database;
// deleteExam below leaves nothing behind.
db.transaction(() => {
  if (db.prepare('SELECT id FROM _migrations WHERE id = 1').get()) return
  const kept = `SELECT id FROM sessions WHERE exam_id IN (SELECT id FROM exams)
    UNION SELECT active_session_id FROM exams WHERE active_session_id IS NOT NULL`
  const removed = {}
  for (const table of ['submissions', 'events', 'session_students']) {
    removed[table] = db.prepare(`DELETE FROM ${table} WHERE session_id NOT IN (${kept})`).run().changes
  }
  removed.sessions = db.prepare(`DELETE FROM sessions WHERE id NOT IN (${kept})`).run().changes
  db.prepare('INSERT INTO _migrations (id) VALUES (1)').run()
  if (Object.values(removed).some(Boolean)) {
    console.log(`Removed data left by deleted exams: ${removed.sessions} sittings, ${removed.submissions} submissions, ${removed.events} activity records, ${removed.session_students} names`)
  }
})()

// Let auth refuse tokens for teachers who were suspended or deleted, or whose
// password was reset, after login.
const selectTeacherStatus = db.prepare('SELECT is_suspended, password_version FROM teachers WHERE id = ?')
configureAuth({
  isBlocked: ({ id, pv = 0 }) => {
    const t = selectTeacherStatus.get(id)
    if (!t) return 'deleted'
    if (t.is_suspended) return 'suspended'
    return t.password_version === pv ? false : 'password changed'
  },
})

// Before the server listens: until there is an admin, registration is open.
await seedAdmin(db)

const DEFAULT_SETTINGS = JSON.stringify({ navigation: 'track', copy_paste: 'track', log_keystrokes: false })

// Only for a sitting that still exists: a student may still be connected when
// the teacher deletes the exam, and that must not leave new records behind.
const insertEvent = db.prepare(`
  INSERT INTO events (id, session_id, student_name, type, detail, paste_text, at)
  SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM sessions WHERE id = ?)
`)
function logEvent(session_id, student_name, type, detail = null, pasteText = null) {
  const at = Date.now()
  insertEvent.run(uuid(), session_id, student_name, type, detail, pasteText, at, session_id)
  return at
}

// What the server knows about a student from the event log. The browser's own
// copy is lost on a reload, so these are what counts.
const countViolations = db.prepare("SELECT COUNT(*) AS n FROM events WHERE session_id = ? AND student_name = ? AND type = 'violation'")
const violationCount = (session_id, student_name) => countViolations.get(session_id, student_name).n
const lastPauseEvent = db.prepare(`
  SELECT type FROM events WHERE session_id = ? AND student_name = ? AND type IN ('paused', 'resumed')
  ORDER BY at DESC, rowid DESC LIMIT 1
`)
const isPaused = (session_id, student_name) => lastPauseEvent.get(session_id, student_name)?.type === 'paused'

function announceJoin(session_id, student_name, ip) {
  const at = logEvent(session_id, student_name, 'joined', ip ? `IP ${ip}` : null)
  io.to(teacherRoom(session_id)).emit('student_joined', { student_name, ip, joined_at: at })
}

// Server-side observation about a student that the monitor should show.
// Logged under its own type and forwarded to the session's teachers.
function flagStudent(session_id, student_name, type, detail) {
  logEvent(session_id, student_name, type, detail)
  io.to(teacherRoom(session_id)).emit('student_flag', { student_name, type, detail, at: Date.now() })
}

function generateCode() {
  return Math.random().toString(36).slice(2, 8).toUpperCase()
}

function uniqueCode() {
  let code = generateCode()
  while (db.prepare('SELECT id FROM exams WHERE code = ?').get(code)) code = generateCode()
  return code
}

// Headline counts for the exam list: the current sitting's activity and how
// many sittings the exam has had.
const countJoined = db.prepare("SELECT COUNT(DISTINCT student_name) AS n FROM events WHERE session_id = ? AND type = 'joined'")
const countSubmitted = db.prepare('SELECT COUNT(*) AS n FROM submissions WHERE session_id = ?')
const countViolators = db.prepare("SELECT COUNT(DISTINCT student_name) AS n FROM events WHERE session_id = ? AND type = 'violation'")
const countSittings = db.prepare('SELECT COUNT(*) AS n FROM sessions WHERE exam_id = ?')
function examSummary(e) {
  const s = e.active_session_id
  return {
    joined: s ? countJoined.get(s).n : 0,
    submitted: s ? countSubmitted.get(s).n : 0,
    violators: s ? countViolators.get(s).n : 0,
    sittings: countSittings.get(e.id).n,
  }
}

setupAccounts({
  app, db,
  // After a password reset old tokens are refused; live feeds opened with one
  // are closed too.
  signOutEverywhere: teacher_id => io.in(accountRoom(teacher_id)).disconnectSockets(),
})

// ── Image upload ─────────────────────────────────────────────────────────────

app.post('/api/upload', requireAuth, (req, res) => {
  upload.single('file')(req, res, err => {
    if (err) {
      const message = err.code === 'LIMIT_FILE_SIZE' ? `File is too large (max ${MAX_UPLOAD_MB} MB)` : err.message
      return res.status(400).json({ error: message })
    }
    if (!req.file) return res.status(400).json({ error: 'No file uploaded' })
    res.json({ url: `/uploads/${req.file.filename}`, kind: ALLOWED_UPLOADS[req.file.mimetype].kind, name: req.file.originalname })
  })
})

// ── Exam routes (teacher-scoped) ─────────────────────────────────────────────

function parseExam(e) {
  return { ...e, questions: JSON.parse(e.questions), settings: JSON.parse(e.settings || DEFAULT_SETTINGS) }
}

// Student-facing view of an exam: same shape as parseExam, minus everything a
// student must never receive (the answer key and the owning teacher's id).
function studentExam(e) {
  const { teacher_id, ...exam } = parseExam(e)
  return { ...exam, questions: exam.questions.map(({ correct, ...q }) => q) }
}

app.get('/api/exams', requireAuth, (req, res) => {
  const exams = db.prepare('SELECT * FROM exams WHERE teacher_id = ? ORDER BY created_at DESC').all(req.teacher.id)
  res.json(exams.map(e => ({ ...parseExam(e), summary: examSummary(e) })))
})

app.post('/api/exams', requireAuth, (req, res) => {
  const { title, questions, time_limit, settings } = req.body
  const id = uuid()
  const code = uniqueCode()
  const sessionId = uuid()
  db.prepare('INSERT INTO sessions (id, exam_id, started_at) VALUES (?, ?, ?)').run(sessionId, id, Date.now())
  db.prepare('INSERT INTO exams (id, teacher_id, title, questions, time_limit, code, active_session_id, settings) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, req.teacher.id, title, JSON.stringify(questions), time_limit || 0, code, sessionId, JSON.stringify(settings || JSON.parse(DEFAULT_SETTINGS)))
  res.json({ id, code })
})

app.get('/api/exams/:id', requireAuth, (req, res) => {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ? AND teacher_id = ?').get(req.params.id, req.teacher.id)
  if (!exam) return res.status(404).json({ error: 'Not found' })
  res.json(parseExam(exam))
})

app.put('/api/exams/:id', requireAuth, (req, res) => {
  const { title, questions, time_limit, settings } = req.body
  const { changes } = db.prepare('UPDATE exams SET title = ?, questions = ?, time_limit = ?, settings = ? WHERE id = ? AND teacher_id = ?')
    .run(title, JSON.stringify(questions), time_limit || 0, JSON.stringify(settings || JSON.parse(DEFAULT_SETTINGS)), req.params.id, req.teacher.id)
  if (!changes) return res.status(404).json({ error: 'This exam no longer exists' })
  res.json({ ok: true })
})

// Deletes an exam with everything students left in it, all or nothing.
const deleteExam = db.transaction(examId => {
  for (const table of ['submissions', 'events', 'session_students']) {
    db.prepare(`DELETE FROM ${table} WHERE session_id IN (SELECT id FROM sessions WHERE exam_id = ?)`).run(examId)
  }
  db.prepare('DELETE FROM sessions WHERE exam_id = ?').run(examId)
  db.prepare('DELETE FROM exams WHERE id = ?').run(examId)
})

app.delete('/api/exams/:id', requireAuth, (req, res) => {
  const exam = db.prepare('SELECT id FROM exams WHERE id = ? AND teacher_id = ?').get(req.params.id, req.teacher.id)
  if (exam) deleteExam(exam.id)
  res.json({ ok: true })
})

// True once anyone has joined or submitted in this sitting.
const sessionHasActivity = db.prepare(`
  SELECT (SELECT COUNT(*) FROM submissions WHERE session_id = ?) +
         (SELECT COUNT(*) FROM events WHERE session_id = ?) +
         (SELECT COUNT(*) FROM session_students WHERE session_id = ?) AS n
`)

app.patch('/api/exams/:id/active', requireAuth, (req, res) => {
  const { is_active } = req.body
  const exam = db.prepare('SELECT * FROM exams WHERE id = ? AND teacher_id = ?').get(req.params.id, req.teacher.id)
  if (!exam) return res.status(404).json({ error: 'Not found' })
  if (is_active && exam.is_archived) return res.status(400).json({ error: 'Unarchive the exam before opening it' })
  let sessionId = exam.active_session_id
  const opening = is_active && !exam.is_active
  const closing = !is_active && exam.is_active
  if (opening) {
    // Each opening is a sitting. If the current sitting already saw activity,
    // start a fresh one so two sittings never merge into one result set. An
    // unused sitting is simply reused.
    const used = sessionId ? sessionHasActivity.get(sessionId, sessionId, sessionId).n > 0 : false
    if (!sessionId || used) {
      sessionId = uuid()
      db.prepare('INSERT INTO sessions (id, exam_id, started_at) VALUES (?, ?, ?)').run(sessionId, exam.id, Date.now())
      db.prepare('UPDATE exams SET active_session_id = ? WHERE id = ?').run(sessionId, exam.id)
    } else {
      db.prepare('UPDATE sessions SET ended_at = NULL WHERE id = ?').run(sessionId)
    }
  } else if (closing && sessionId) {
    db.prepare('UPDATE sessions SET ended_at = ? WHERE id = ? AND ended_at IS NULL').run(Date.now(), sessionId)
  }
  db.prepare('UPDATE exams SET is_active = ? WHERE id = ?').run(is_active ? 1 : 0, exam.id)
  res.json({ ok: true, session_id: sessionId })
})

// A closed copy of the exam with its own code and fresh question ids.
app.post('/api/exams/:id/duplicate', requireAuth, (req, res) => {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ? AND teacher_id = ?').get(req.params.id, req.teacher.id)
  if (!exam) return res.status(404).json({ error: 'Not found' })
  const id = uuid()
  const code = uniqueCode()
  const sessionId = uuid()
  const questions = JSON.parse(exam.questions).map(q => ({ ...q, id: uuid() }))
  db.prepare('INSERT INTO sessions (id, exam_id, started_at) VALUES (?, ?, ?)').run(sessionId, id, Date.now())
  db.prepare('INSERT INTO exams (id, teacher_id, title, questions, time_limit, code, active_session_id, settings) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, req.teacher.id, `${exam.title} (copy)`, JSON.stringify(questions), exam.time_limit, code, sessionId, exam.settings || DEFAULT_SETTINGS)
  res.json({ id, code })
})

// A new join code. Students already in keep working; new joins need it.
app.post('/api/exams/:id/code', requireAuth, (req, res) => {
  const exam = db.prepare('SELECT id FROM exams WHERE id = ? AND teacher_id = ?').get(req.params.id, req.teacher.id)
  if (!exam) return res.status(404).json({ error: 'Not found' })
  const code = uniqueCode()
  db.prepare('UPDATE exams SET code = ? WHERE id = ?').run(code, exam.id)
  res.json({ code })
})

// Archiving closes the exam and hides it from the main list; results stay.
app.patch('/api/exams/:id/archive', requireAuth, (req, res) => {
  const exam = db.prepare('SELECT * FROM exams WHERE id = ? AND teacher_id = ?').get(req.params.id, req.teacher.id)
  if (!exam) return res.status(404).json({ error: 'Not found' })
  const archiving = !!req.body.is_archived
  if (archiving && exam.is_active) {
    if (exam.active_session_id) db.prepare('UPDATE sessions SET ended_at = ? WHERE id = ? AND ended_at IS NULL').run(Date.now(), exam.active_session_id)
    db.prepare('UPDATE exams SET is_active = 0 WHERE id = ?').run(exam.id)
  }
  db.prepare('UPDATE exams SET is_archived = ? WHERE id = ?').run(archiving ? 1 : 0, exam.id)
  res.json({ ok: true, is_archived: archiving })
})

// Every sitting of an exam, newest first, with headline counts.
app.get('/api/exams/:id/sessions', requireAuth, (req, res) => {
  const exam = db.prepare('SELECT id, active_session_id FROM exams WHERE id = ? AND teacher_id = ?').get(req.params.id, req.teacher.id)
  if (!exam) return res.status(404).json({ error: 'Not found' })
  const rows = db.prepare(`
    SELECT s.id, s.started_at, s.ended_at,
      (SELECT COUNT(*) FROM submissions WHERE session_id = s.id) AS submission_count,
      (SELECT COUNT(DISTINCT student_name) FROM events WHERE session_id = s.id AND type = 'joined') AS student_count
    FROM sessions s
    WHERE s.exam_id = ?
    ORDER BY s.started_at DESC
  `).all(exam.id)
  res.json(rows.map(r => ({ ...r, is_current: r.id === exam.active_session_id })))
})

// ── Student-facing routes (no auth) ──────────────────────────────────────────

// Looks a code up. The questions come only from joining (below), which is on
// the record under a name.
app.get('/api/exams/code/:code', (req, res) => {
  const exam = db.prepare('SELECT * FROM exams WHERE code = ?').get(req.params.code.toUpperCase())
  if (!exam) return res.status(404).json({ error: 'Invalid code' })
  if (!exam.is_active) return res.status(400).json({ error: 'This exam is not open yet. Wait for your teacher to open it.' })
  res.json({ title: exam.title, active_session_id: exam.active_session_id })
})

// A name belongs to one student per sitting. The first browser to join under
// it registers a random key, and only that key can rejoin, use the live feed
// or submit as that name. A second student with the same name is told when
// they join, not after their work has been thrown away.
const selectSubmission = db.prepare('SELECT * FROM submissions WHERE session_id = ? AND student_name = ?')
const selectStudent = db.prepare('SELECT * FROM session_students WHERE session_id = ? AND student_name = ?')
const studentWithKey = (session_id, student_name, key) => {
  const row = selectStudent.get(session_id, student_name)
  return row && row.student_key === key ? row : null
}

app.post('/api/sessions/:id/students', (req, res) => {
  const session_id = req.params.id
  const { student_key } = req.body || {}
  const student_name = normalizeStudentName(req.body?.student_name)
  if (!student_name) return res.status(400).json({ error: 'Please enter your name.' })
  if (typeof student_key !== 'string' || student_key.length < 16 || student_key.length > 100) {
    return res.status(400).json({ error: 'student_key is required' })
  }
  const exam = db.prepare('SELECT * FROM exams WHERE active_session_id = ? AND is_active = 1').get(session_id)
  if (!exam) {
    return res.status(400).json({ error: 'This exam is not open. Check with your teacher.' })
  }
  const holder = selectStudent.get(session_id, student_name)
  const newDevice = Boolean(holder) && holder.student_key !== student_key
  if (newDevice && !holder.released) {
    return res.status(409).json({ error: `Someone named “${student_name}” is already in this exam. Add your last name or initial. If that was you on another device, ask your teacher to let you back in.` })
  }
  if (selectSubmission.get(session_id, student_name)) {
    return res.status(409).json({ error: `“${student_name}” has already submitted this exam. If that was not you, tell your teacher.` })
  }
  // The clock starts at the first join and is kept here, so neither rejoining
  // nor clearing the browser restarts it.
  const now = Date.now()
  let deadline = holder?.deadline_at ?? null
  if (!holder) {
    if (exam.time_limit > 0) deadline = now + exam.time_limit * 60_000
    db.prepare('INSERT INTO session_students (session_id, student_name, student_key, joined_at, deadline_at) VALUES (?, ?, ?, ?, ?)')
      .run(session_id, student_name, student_key, now, deadline)
    announceJoin(session_id, student_name, req.ip || null)
  } else if (newDevice) {
    // The teacher let this student move. From here on only the new device
    // counts; the old one is dropped without being logged as leaving.
    for (const id of [...(io.sockets.adapter.rooms.get(ownRoom(session_id, student_name)) || [])]) {
      const old = io.sockets.sockets.get(id)
      if (old) { old.data = {}; old.disconnect(true) }
    }
    db.prepare('UPDATE session_students SET student_key = ?, released = 0, has_connected = 0 WHERE session_id = ? AND student_name = ?')
      .run(student_key, session_id, student_name)
    announceJoin(session_id, student_name, req.ip || null)
    flagStudent(session_id, student_name, 'new_device', 'Continued on another device')
  } else if (holder.released) {
    // Back on the original device after all, so the offer to move ends.
    db.prepare('UPDATE session_students SET released = 0 WHERE session_id = ? AND student_name = ?').run(session_id, student_name)
  }
  // Time left rather than a time of day: the student's clock may be wrong.
  res.json({
    student_name,
    exam: studentExam(exam),
    time_left_ms: deadline === null ? null : Math.max(0, deadline - now),
    saved_answers: holder?.draft ? JSON.parse(holder.draft) : null,
    new_device: newDevice,
  })
})

// The student's answers so far, replaced on every save. Not a submission: it
// is what a new device continues from, or what the teacher can hand in for a
// student who cannot come back.
app.put('/api/sessions/:id/draft', (req, res) => {
  const session_id = req.params.id
  const { student_key, answers } = req.body || {}
  const student_name = normalizeStudentName(req.body?.student_name)
  if (!answers || typeof answers !== 'object' || Array.isArray(answers)) return res.status(400).json({ error: 'answers are required' })
  if (!studentWithKey(session_id, student_name, student_key)) {
    return res.status(403).json({ error: 'This exam was continued on another device. What you type here is no longer saved.' })
  }
  if (selectSubmission.get(session_id, student_name)?.from_draft === 0) {
    return res.status(409).json({ error: 'This exam has already been submitted.' })
  }
  const at = Date.now()
  db.prepare('UPDATE session_students SET draft = ?, draft_at = ? WHERE session_id = ? AND student_name = ?')
    .run(JSON.stringify(answers), at, session_id, student_name)
  io.to(teacherRoom(session_id)).emit('student_saved', { student_name, at })
  res.json({ ok: true })
})

// Late work is kept, because it may only have been waiting for a connection,
// but it is marked so the teacher can decide. The allowance covers slow
// networks. Returns null for work that is on time. `at` is when the answers
// were last known to be complete: now, or when they were last saved.
const LATE_ALLOWANCE_MS = 2 * 60_000
function lateness(session_id, student, at = Date.now()) {
  const { ended_at } = db.prepare('SELECT ended_at FROM sessions WHERE id = ?').get(session_id) || {}
  const past = due => (due && at > due + LATE_ALLOWANCE_MS ? Math.floor((at - due) / 60_000) : 0)
  const overtime = past(student.deadline_at), afterClose = past(ended_at)
  return [overtime && `${overtime} min over time`, afterClose && `${afterClose} min after the exam closed`].filter(Boolean).join(', ') || null
}

// Stores a student's answers as their submission and tells the monitor. One
// the teacher handed in from saved answers gives way to the student's own.
function storeSubmission({ session_id, student_name, answers, violations, ip, late, from_draft }) {
  const previous = selectSubmission.get(session_id, student_name)
  const id = previous?.id || uuid()
  // Points already given stay with the answers that did not change.
  const before = JSON.parse(previous?.answers || '{}')
  const grades = Object.fromEntries(Object.entries(JSON.parse(previous?.grades || '{}')).filter(([q]) => before[q] === answers[q]))
  db.transaction(() => {
    db.prepare('DELETE FROM submissions WHERE id = ?').run(id)
    db.prepare('INSERT INTO submissions (id, session_id, student_name, answers, violations, ip, late, from_draft, grades) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, session_id, student_name, JSON.stringify(answers), violations, ip, late, from_draft, JSON.stringify(grades))
    if (!from_draft) db.prepare('UPDATE session_students SET draft = NULL, draft_at = NULL, released = 0 WHERE session_id = ? AND student_name = ?').run(session_id, student_name)
  })()
  io.to(teacherRoom(session_id)).emit('submission', { id, student_name, violations, answers, ip, late, from_draft, grades, submitted_at: Date.now() })
  return id
}

app.post('/api/submissions', (req, res) => {
  const { session_id, student_key, answers, violations } = req.body || {}
  const student_name = normalizeStudentName(req.body?.student_name)
  if (typeof session_id !== 'string' || !session_id || !student_name) return res.status(400).json({ error: 'session_id and student_name are required' })
  const student = studentWithKey(session_id, student_name, student_key)
  if (!student) {
    return res.status(403).json({ error: `This device is not in the exam as “${student_name}”, or the exam was continued on another device.` })
  }
  // First submission stands. The client retries until it gets a success, so a
  // repeat after a lost response must succeed with the original id. A second
  // attempt after a refresh is worth the teacher's attention, so it is logged.
  const existing = selectSubmission.get(session_id, student_name)
  if (existing && !existing.from_draft) {
    flagStudent(session_id, student_name, 'duplicate_submission', 'Second submission ignored; first one kept')
    return res.json({ id: existing.id, duplicate: true })
  }
  // The browser may know of violations it could not send, but it can only add
  // to what the server counted, never lower it.
  const reported = Number.isInteger(violations) ? violations : 0
  const total = Math.max(violationCount(session_id, student_name), reported)
  const late = lateness(session_id, student)
  logEvent(session_id, student_name, 'submitted', late)
  const id = storeSubmission({ session_id, student_name, answers: answers || {}, violations: total, ip: req.ip || null, late, from_draft: 0 })
  res.json({ id })
})

// ── Session / results routes (teacher-scoped via session→exam→teacher) ────────

// The session row for a session id, but only if its exam belongs to the given
// teacher. Shared by the HTTP middleware below and the socket monitor join.
const selectOwnedSession = db.prepare(`
  SELECT s.* FROM sessions s
  JOIN exams e ON e.id = s.exam_id
  WHERE s.id = ? AND e.teacher_id = ?
`)

// Resolves :id to a session and checks it belongs to an exam owned by the
// requesting teacher. A missing session, another teacher's exam, or an exam
// with no owner all answer 404, so the id's existence is never confirmed.
function requireSessionOwner(req, res, next) {
  const session = selectOwnedSession.get(req.params.id, req.teacher.id)
  if (!session) return res.status(404).json({ error: 'Not found' })
  req.examSession = session
  next()
}

app.get('/api/sessions/:id', requireAuth, requireSessionOwner, (req, res) => {
  res.json(req.examSession)
})

app.get('/api/sessions/:id/submissions', requireAuth, requireSessionOwner, (req, res) => {
  const subs = db.prepare('SELECT * FROM submissions WHERE session_id = ? ORDER BY submitted_at DESC').all(req.params.id)
  res.json(subs.map(s => ({ ...s, answers: JSON.parse(s.answers), grades: JSON.parse(s.grades || '{}') })))
})

// Gives one written answer or drawing its points; null takes them back.
app.put('/api/sessions/:id/submissions/:submission/grade', requireAuth, requireSessionOwner, (req, res) => {
  const { question_id, points, from_draft } = req.body || {}
  const sub = db.prepare('SELECT * FROM submissions WHERE id = ? AND session_id = ?').get(req.params.submission, req.params.id)
  if (!sub) return res.status(404).json({ error: 'This submission no longer exists' })
  const { questions } = db.prepare('SELECT questions FROM exams WHERE id = ?').get(req.examSession.exam_id)
  const question = JSON.parse(questions).find(q => q.id === question_id)
  if (!question || question.type === 'multiple_choice') return res.status(400).json({ error: 'This question cannot be graded by hand' })
  // The teacher was looking at answers they had handed in for the student,
  // and the student's own have replaced them since.
  if (Boolean(from_draft) !== Boolean(sub.from_draft)) return res.status(409).json({ error: 'The student has now submitted their own answers. Check them before grading.' })
  const max = questionPoints(question)
  const given = points === null ? null : parsePoints(points, max)
  if (points !== null && given === null) return res.status(400).json({ error: `Enter 0 to ${max}` })
  const grades = JSON.parse(sub.grades || '{}')
  if (given === null) delete grades[question.id]
  else grades[question.id] = { points: given, max }
  db.prepare('UPDATE submissions SET grades = ? WHERE id = ?').run(JSON.stringify(grades), sub.id)
  io.to(teacherRoom(req.params.id)).emit('graded', { id: sub.id, grades })
  res.json({ grades })
})

// Who is in the sitting right now, as the server sees it.
app.get('/api/sessions/:id/students', requireAuth, requireSessionOwner, (req, res) => {
  const rows = db.prepare('SELECT student_name, draft_at, released FROM session_students WHERE session_id = ?').all(req.params.id)
  res.json(rows.map(r => ({ student_name: r.student_name, saved_at: r.draft_at, released: Boolean(r.released), connected: isConnected(req.params.id, r.student_name) })))
})

// Lets a student whose device died or was wiped rejoin under the same name
// from another one, with their saved answers and their own clock. The next
// device to join with the name gets it; until then the old one keeps working.
app.post('/api/sessions/:id/students/release', requireAuth, requireSessionOwner, (req, res) => {
  const session_id = req.params.id, student_name = normalizeStudentName(req.body?.student_name)
  if (!selectStudent.get(session_id, student_name)) return res.status(404).json({ error: 'No such student in this sitting' })
  if (selectSubmission.get(session_id, student_name)) return res.status(409).json({ error: `${student_name} has already submitted` })
  db.prepare('UPDATE session_students SET released = 1 WHERE session_id = ? AND student_name = ?').run(session_id, student_name)
  flagStudent(session_id, student_name, 'released', 'Teacher allowed rejoining from another device')
  res.json({ ok: true })
})

// Hands in a student's saved answers for them.
app.post('/api/sessions/:id/students/hand-in', requireAuth, requireSessionOwner, (req, res) => {
  const session_id = req.params.id, student_name = normalizeStudentName(req.body?.student_name)
  const student = selectStudent.get(session_id, student_name)
  if (!student?.draft) return res.status(404).json({ error: 'This student has no saved answers' })
  if (selectSubmission.get(session_id, student_name)) return res.status(409).json({ error: `${student_name} has already submitted` })
  flagStudent(session_id, student_name, 'handed_in', 'Teacher handed in the saved answers')
  storeSubmission({
    session_id, student_name,
    answers: JSON.parse(student.draft),
    violations: violationCount(session_id, student_name),
    ip: null,
    late: lateness(session_id, student, student.draft_at),
    from_draft: 1,
  })
  res.json({ ok: true })
})

app.get('/api/sessions/:id/events', requireAuth, requireSessionOwner, (req, res) => {
  const events = db.prepare('SELECT * FROM events WHERE session_id = ? ORDER BY at ASC').all(req.params.id)
  res.json(events)
})

app.get('/api/sessions/:id/export.csv', requireAuth, requireSessionOwner, (req, res) => {
  const session = req.examSession
  const exam = db.prepare('SELECT * FROM exams WHERE id = ?').get(session.exam_id)
  const questions = JSON.parse(exam.questions)
  const subs = db.prepare('SELECT * FROM submissions WHERE session_id = ? ORDER BY submitted_at ASC').all(req.params.id)
  const events = db.prepare('SELECT * FROM events WHERE session_id = ? ORDER BY at ASC').all(req.params.id)

  const eventsByStudent = {}
  for (const e of events) {
    if (!eventsByStudent[e.student_name]) eventsByStudent[e.student_name] = []
    eventsByStudent[e.student_name].push(e)
  }

  const mcQuestions = questions.filter(q => q.type === 'multiple_choice')
  const headers = [
    'Student Name', 'IP Address', 'Submitted At', 'Late',
    `Score (MC ${mcQuestions.length} questions)`,
    'Total Points', 'Points Possible', 'Still To Grade',
    'Violations', 'Copy/Paste Events', 'Brief Exits', 'Environment Flags',
    ...questions.flatMap((q, i) => [`Q${i + 1}: ${q.text}`, `Q${i + 1} Points (of ${questionPoints(q)})`]),
    'Action Log'
  ]

  function answerText(q, ans) {
    if (q.type === 'multiple_choice') {
      if (ans === undefined) return '(no answer)'
      return `${q.options[ans]} ${ans === q.correct ? '[CORRECT]' : '[WRONG]'}`
    }
    if (q.type === 'drawing') return ans ? '[drawing submitted]' : '(no drawing)'
    return ans || '(no answer)'
  }

  const rows = subs.map(s => {
    const answers = JSON.parse(s.answers)
    const grades = JSON.parse(s.grades || '{}')
    const score = scoreSubmission(questions, { answers, grades })
    const mcCorrect = mcQuestions.filter(q => answers[q.id] === q.correct).length
    const studentEvents = eventsByStudent[s.student_name] || []
    const copyPasteCount = studentEvents.filter(e => e.type === 'note').length
    const briefExitCount = studentEvents.filter(e => e.type === 'brief_exit').length
    const envCount = studentEvents.filter(e => e.type === 'env').length
    // Prefer the IP saved with the submission; fall back to the join event.
    const joinIp = studentEvents.find(e => e.type === 'joined' && e.detail?.startsWith('IP '))?.detail?.slice(3)
    const actionLog = studentEvents
      .map(e => `[${new Date(e.at).toLocaleTimeString()}] ${e.type}${e.detail ? ': ' + e.detail : ''}`)
      .join(' | ')
    return [
      s.student_name,
      s.ip || joinIp || '',
      new Date(s.submitted_at * 1000).toLocaleString(),
      s.late || '',
      mcQuestions.length > 0 ? `${mcCorrect}/${mcQuestions.length}` : 'N/A',
      // No total until it is final, so a part of one is never copied as a mark.
      score.ungraded ? '' : score.points, score.max, score.ungraded,
      s.violations, copyPasteCount, briefExitCount, envCount,
      ...questions.flatMap(q => [answerText(q, answers[q.id]), gradeAnswer(q, answers[q.id], grades[q.id]).points ?? '']),
      actionLog
    ]
  })

  // Students choose their names and answers, and a spreadsheet runs a cell
  // that starts like a formula. A leading apostrophe makes it plain text.
  // Plain numbers such as -5 are safe and stay as they are.
  const plainText = v => (/^[=+\-@\t\r]/.test(v) && !/^[+-]?\d+([.,]\d+)?$/.test(v) ? `'${v}` : v)
  const escape = v => `"${plainText(String(v ?? '')).replace(/"/g, '""')}"`
  const csv = [headers, ...rows].map(row => row.map(escape).join(',')).join('\n')
  res.setHeader('Content-Type', 'text/csv')
  res.setHeader('Content-Disposition', `attachment; filename="${exam.title.replace(/[^a-z0-9]/gi, '_')}_results.csv"`)
  res.send(csv)
})

// ── Admin routes ──────────────────────────────────────────────────────────────

app.get('/api/admin/stats', requireAdmin, (req, res) => {
  const teachers   = db.prepare('SELECT COUNT(*) as n FROM teachers WHERE is_admin = 0').get().n
  const exams      = db.prepare('SELECT COUNT(*) as n FROM exams').get().n
  const sessions   = db.prepare('SELECT COUNT(*) as n FROM sessions').get().n
  const submissions = db.prepare('SELECT COUNT(*) as n FROM submissions').get().n
  res.json({ teachers, exams, sessions, submissions })
})

app.get('/api/admin/teachers', requireAdmin, (req, res) => {
  const teachers = db.prepare(`
    SELECT t.id, t.email, t.name, t.is_suspended, t.created_at,
           COUNT(e.id) as exam_count
    FROM teachers t
    LEFT JOIN exams e ON e.teacher_id = t.id
    WHERE t.is_admin = 0
    GROUP BY t.id
    ORDER BY t.created_at DESC
  `).all()
  res.json(teachers)
})

app.patch('/api/admin/teachers/:id/suspend', requireAdmin, (req, res) => {
  const { is_suspended } = req.body
  db.prepare('UPDATE teachers SET is_suspended = ? WHERE id = ? AND is_admin = 0')
    .run(is_suspended ? 1 : 0, req.params.id)
  res.json({ ok: true })
})

app.delete('/api/admin/teachers/:id', requireAdmin, (req, res) => {
  // Every exam with its student data, then the teacher.
  for (const exam of db.prepare('SELECT id FROM exams WHERE teacher_id = ?').all(req.params.id)) deleteExam(exam.id)
  db.prepare('DELETE FROM account_links WHERE teacher_id = ?').run(req.params.id)
  db.prepare('DELETE FROM teachers WHERE id = ? AND is_admin = 0').run(req.params.id)
  res.json({ ok: true })
})

app.get('/api/admin/teachers/:id/exams', requireAdmin, (req, res) => {
  const exams = db.prepare(`
    SELECT e.*, COUNT(s.id) as submission_count
    FROM exams e
    LEFT JOIN sessions ss ON ss.exam_id = e.id
    LEFT JOIN submissions s ON s.session_id = ss.id
    WHERE e.teacher_id = ?
    GROUP BY e.id
    ORDER BY e.created_at DESC
  `).all(req.params.id)
  res.json(exams.map(e => ({ ...e, questions: JSON.parse(e.questions), settings: JSON.parse(e.settings || '{}') })))
})

setupBackups({ app, db, dbPath, uploadsDir, requireAdmin })

// ── Socket.IO ─────────────────────────────────────────────────────────────────

const selectNoteExam = db.prepare(`
  SELECT exams.settings, exams.questions
  FROM sessions JOIN exams ON exams.id = sessions.exam_id
  WHERE sessions.id = ?
`)

io.on('connection', (socket) => {
  // Anyone can connect and send anything, and an exception in a socket handler
  // would end the process for every exam. Register handlers through this: the
  // payload is always an object, and a bad message is dropped.
  const guard = (label, fn) => {
    try { fn() } catch (err) { console.error(`Ignored bad socket message (${label}): ${err.message}`) }
  }
  const on = (event, handler) => socket.on(event, payload => {
    guard(event, () => handler(payload && typeof payload === 'object' ? payload : {}))
  })

  // Teacher monitor joining a session's live feed. Needs the teacher's JWT and
  // ownership of the session's exam; otherwise the socket joins nothing.
  on('join_session', ({ session_id, token }) => {
    const teacher = teacherFromToken(token)
    const session = teacher && session_id ? selectOwnedSession.get(session_id, teacher.id) : null
    if (!session) {
      socket.emit('join_denied', { session_id })
      return
    }
    socket.join([teacherRoom(session_id), accountRoom(teacher.id)])
  })

  // Tells the student's browser what the server has on record, so a reload
  // resets neither the violation count nor a teacher's pause.
  function sendState() {
    const { session_id, student_name } = socket.data
    socket.emit('student_state', { violations: violationCount(session_id, student_name), paused: isPaused(session_id, student_name) })
  }

  // Students identify themselves in the connection handshake, so the identity
  // is fixed before any event arrives (including events buffered while
  // offline) and nothing in an event payload can name another student.
  // The name must have been joined under with the same key; anything else is
  // ignored.
  guard('handshake', () => {
    const auth = socket.handshake.auth || {}
    if (auth.role !== 'student') return
    const session_id = String(auth.session_id || '')
    const student_name = normalizeStudentName(auth.student_name)
    const row = studentWithKey(session_id, student_name, auth.student_key)
    if (!row) return
    socket.join([studentRoom(session_id), ownRoom(session_id, student_name)])
    socket.data.session_id = session_id
    socket.data.student_name = student_name
    // The first connection belongs to the join already on record; later ones
    // are the student coming back.
    if (row.has_connected) announceJoin(session_id, student_name, socketIp(socket))
    else db.prepare('UPDATE session_students SET has_connected = 1 WHERE session_id = ? AND student_name = ?').run(session_id, student_name)
    sendState()
  })
  // The identity the handshake established, or null for a socket that is not
  // a joined student. Student events are dropped without it.
  const student = () => (socket.data.session_id && socket.data.student_name ? socket.data : null)

  on('violation', ({ reason }) => {
    const s = student(); if (!s) return
    const why = String(reason || 'switched away from exam')
    const count = violationCount(s.session_id, s.student_name) + 1
    logEvent(s.session_id, s.student_name, 'violation', `#${count} – ${why}`)
    io.to(teacherRoom(s.session_id)).emit('student_violation', { student_name: s.student_name, count, reason: why, at: Date.now() })
    // One sent while offline can arrive after the answers did.
    db.prepare('UPDATE submissions SET violations = MAX(violations, ?) WHERE session_id = ? AND student_name = ?').run(count, s.session_id, s.student_name)
    sendState()
  })

  // Something about the student's setup worth a look: a small window beside
  // something else, a second display. Informational, never a violation.
  on('env', ({ detail }) => {
    const s = student(); if (!s) return
    logEvent(s.session_id, s.student_name, 'env', String(detail || ''))
    io.to(teacherRoom(s.session_id)).emit('student_env', { student_name: s.student_name, detail, at: Date.now() })
  })

  on('note', ({ action, question_id, paste_text, blocked }) => {
    const s = student(); if (!s) return
    if (action !== 'copied text' && action !== 'pasted text') return

    const exam = selectNoteExam.get(s.session_id)
    if (!exam || JSON.parse(exam.settings || DEFAULT_SETTINGS)?.copy_paste === 'off') return

    let detail = action
    let pasteText = null
    if (action === 'pasted text' && typeof question_id === 'string') {
      const index = JSON.parse(exam.questions).findIndex(q =>
        String(q.id) === question_id && (q.type === 'short_answer' || q.type === 'essay')
      )
      if (index !== -1) {
        detail = `attempted to paste into Question ${index + 1}${blocked === true ? ' (blocked)' : ''}`
        pasteText = limitPasteText(paste_text)
      }
    }
    const at = logEvent(s.session_id, s.student_name, 'note', detail, pasteText)
    io.to(teacherRoom(s.session_id)).emit('student_note', { student_name: s.student_name, action: detail, paste_text: pasteText, at })
  })

  // Left and came back inside the grace window. Not a violation by itself;
  // the client escalates a burst of these into one.
  on('brief_exit', ({ reason }) => {
    const s = student(); if (!s) return
    logEvent(s.session_id, s.student_name, 'brief_exit', String(reason || ''))
    io.to(teacherRoom(s.session_id)).emit('student_brief_exit', { student_name: s.student_name, reason, at: Date.now() })
  })

  // Teacher pauses/resumes a specific student (e.g. bathroom break). Honoured
  // only from a socket that has joined this session's teacher room. Sent to
  // both rooms: the matching student suppresses violations, and the monitor
  // reflects the paused state.
  on('set_pause', ({ session_id, student_name, paused }) => {
    if (!socket.rooms.has(teacherRoom(session_id))) return
    logEvent(session_id, student_name, paused ? 'paused' : 'resumed')
    io.to(studentRoom(session_id)).to(teacherRoom(session_id))
      .emit('pause_state', { student_name, paused: !!paused, at: Date.now() })
  })

  on('keystrokes', ({ keys }) => {
    const s = student(); if (!s) return
    if (!Array.isArray(keys) || !keys.length) return
    const detail = keys.map(k => k.key).join(', ')
    logEvent(s.session_id, s.student_name, 'keystrokes', detail)
    io.to(teacherRoom(s.session_id)).emit('student_keystrokes', { student_name: s.student_name, keys, at: Date.now() })
  })

  on('disconnect', () => {
    const { session_id, student_name } = socket.data
    // On a reload the new connection can arrive before the old one ends.
    if (session_id && student_name && !isConnected(session_id, student_name)) {
      logEvent(session_id, student_name, 'disconnected')
      io.to(teacherRoom(session_id)).emit('student_left', { student_name, at: Date.now() })
    }
  })
})

// ── Static frontend ───────────────────────────────────────────────────────────

const distPath = path.join(__dirname, '../dist')
app.use(express.static(distPath))
app.use((req, res, next) => {
  if (req.path.startsWith('/api') || req.path.startsWith('/socket.io')) return next()
  res.sendFile(path.join(distPath, 'index.html'), err => { if (err) next(err) })
})

const PORT = process.env.PORT || 3001
httpServer.listen(PORT, () => console.log(`ExamLock server running on http://localhost:${PORT}`))
