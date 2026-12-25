// Teacher accounts: signing in, invitations, password resets, and the limit on
// wrong passwords.
import bcrypt from 'bcryptjs'
import { createHash, randomBytes } from 'node:crypto'
import { v4 as uuid } from 'uuid'
import { signToken, signDevice, readDevice, requireAuth, requireAdmin } from './auth.js'
import { createLimiter } from './limiter.js'

const MINUTE = 60 * 1000
const DAY = 24 * 60 * MINUTE
const WINDOW = 15 * MINUTE
const MAX_PER_ACCOUNT = 10
const MAX_PER_ADDRESS = 50
const MIN_PASSWORD = 8
const LIFETIME = { invite: 7 * DAY, reset: DAY }

const text = value => (typeof value === 'string' ? value.trim() : '')
const normalizeEmail = value => text(value).toLowerCase()
const hashToken = token => createHash('sha256').update(String(token)).digest('hex')

function passwordProblem(password) {
  if (typeof password !== 'string' || password.length < MIN_PASSWORD) return `Use a password of at least ${MIN_PASSWORD} characters`
  // bcrypt ignores everything after 72 bytes.
  if (Buffer.byteLength(password) > 72) return 'Use a shorter password (72 characters at most)'
  return null
}

// Creates the superadmin from ADMIN_EMAIL and ADMIN_PASSWORD. An existing
// account keeps its password unless RESET_ADMIN_PASSWORD=1 asks to set it to
// ADMIN_PASSWORD, the way back in for an admin who forgot it.
export async function seedAdmin(db) {
  const email = normalizeEmail(process.env.ADMIN_EMAIL)
  const password = process.env.ADMIN_PASSWORD
  if (!email || !password) return
  const existing = db.prepare('SELECT id, is_admin, password_hash FROM teachers WHERE email = ?').get(email)
  if (!existing) {
    db.prepare('INSERT INTO teachers (id, email, name, password_hash, is_admin) VALUES (?, ?, ?, ?, 1)')
      .run(uuid(), email, 'Admin', await bcrypt.hash(password, 10))
    console.log('Superadmin created from ADMIN_EMAIL')
    return
  }
  if (!existing.is_admin) {
    db.prepare('UPDATE teachers SET is_admin = 1 WHERE id = ?').run(existing.id)
    console.log('Granted admin to the existing account in ADMIN_EMAIL')
  }
  if (process.env.RESET_ADMIN_PASSWORD === '1' && !await bcrypt.compare(password, existing.password_hash)) {
    db.prepare('UPDATE teachers SET password_hash = ?, password_version = password_version + 1 WHERE id = ?')
      .run(await bcrypt.hash(password, 10), existing.id)
    console.log('Admin password set to ADMIN_PASSWORD. Remove RESET_ADMIN_PASSWORD now.')
  }
}

export function setupAccounts({ app, db, signOutEverywhere }) {
  const attempts = createLimiter(WINDOW)
  // Compared against when the account does not exist, so that the time taken
  // does not tell which emails have an account.
  const noAccountHash = bcrypt.hashSync(randomBytes(16).toString('hex'), 10)

  const byEmail = db.prepare('SELECT * FROM teachers WHERE email = ?')
  const byId = db.prepare('SELECT * FROM teachers WHERE id = ?')
  const hasAdmin = db.prepare('SELECT 1 FROM teachers WHERE is_admin = 1 LIMIT 1')
  // Without an admin nobody could invite, so anyone may register.
  const isOpen = () => !hasAdmin.get()

  const session = t => {
    const teacher = { id: t.id, email: t.email, name: t.name, is_admin: !!t.is_admin }
    return { token: signToken({ ...teacher, pv: t.password_version }), teacher, device: signDevice(t.id) }
  }

  // ── One-time links ────────────────────────────────────────────────────────
  // Only a hash is stored, so a copy of the database holds no usable links.
  const insertLink = db.prepare('INSERT INTO account_links (id, kind, teacher_id, note, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)')
  const selectLink = db.prepare('SELECT * FROM account_links WHERE id = ? AND kind = ? AND expires_at > ?')
  const deleteLink = db.prepare('DELETE FROM account_links WHERE id = ?')
  function createLink(kind, { teacher_id = null, note = null } = {}) {
    const now = Date.now()
    db.prepare('DELETE FROM account_links WHERE expires_at <= ? OR (kind = ? AND teacher_id = ?)').run(now, kind, teacher_id)
    const token = randomBytes(32).toString('base64url')
    const expires_at = now + LIFETIME[kind]
    insertLink.run(hashToken(token), kind, teacher_id, note, now, expires_at)
    return { token, expires_at }
  }
  const findLink = (kind, token) => (typeof token === 'string' && token ? selectLink.get(hashToken(token), kind, Date.now()) : undefined)
  const LINK_GONE = 'This link has expired or was already used. Ask your administrator for a new one.'

  // ── Signing in ────────────────────────────────────────────────────────────

  app.post('/api/auth/login', async (req, res) => {
    const email = normalizeEmail(req.body?.email)
    const password = typeof req.body?.password === 'string' ? req.body.password : ''
    if (!email || !password) return res.status(400).json({ error: 'Enter your email and password' })
    const teacher = byEmail.get(email)

    // Wrong passwords count per account. A browser that signed in to this
    // account before has its own count, so somebody guessing elsewhere cannot
    // lock the teacher out. The address limit slows guessing across accounts;
    // it is an extra only, because a client may be able to fake its address.
    const device = readDevice(req.body.device)
    const known = teacher && device?.teacher_id === teacher.id
    const limits = known
      ? [[`device:${device.id}`, MAX_PER_ACCOUNT]]
      : [[`account:${email}`, MAX_PER_ACCOUNT], [`address:${req.ip}`, MAX_PER_ADDRESS]]
    const wait = Math.max(...limits.map(([key, max]) => attempts.wait(key, max)))
    if (wait > 0) {
      const minutes = Math.ceil(wait / MINUTE)
      res.setHeader('Retry-After', Math.ceil(wait / 1000))
      return res.status(429).json({ error: `Too many wrong passwords. Try again in ${minutes} minute${minutes === 1 ? '' : 's'}.` })
    }
    // Counted before the slow comparison, so parallel guesses cannot slip by.
    for (const [key] of limits) attempts.add(key)
    const ok = await bcrypt.compare(password, teacher?.password_hash || noAccountHash)
    if (!teacher || !ok) return res.status(401).json({ error: 'Invalid email or password' })
    attempts.clear(limits[0][0])
    if (!known) attempts.undo(limits[1][0])

    // Read again: the account may have changed during the comparison.
    const current = byId.get(teacher.id)
    if (!current || current.password_version !== teacher.password_version) return res.status(401).json({ error: 'Invalid email or password' })
    if (current.is_suspended) return res.status(403).json({ error: 'This account has been suspended. Contact your administrator.' })
    res.json(session(current))
  })

  // `device` marks browsers that were signed in before this limit existed.
  app.get('/api/auth/me', requireAuth, (req, res) => {
    const { id, email, name, is_admin } = req.teacher
    res.json({ teacher: { id, email, name, is_admin }, device: signDevice(id) })
  })

  // ── Registering and resetting ─────────────────────────────────────────────

  app.get('/api/auth/register', (req, res) => res.json({ open: isOpen() }))

  app.post('/api/auth/register', async (req, res) => {
    const email = normalizeEmail(req.body?.email)
    const name = text(req.body?.name)
    const { password, invite } = req.body || {}
    if (!isOpen() && !findLink('invite', invite)) {
      return res.status(403).json({ error: invite ? LINK_GONE : 'You need an invitation link from your administrator to register.' })
    }
    if (!email || !name || !password) return res.status(400).json({ error: 'All fields required' })
    const problem = passwordProblem(password)
    if (problem) return res.status(400).json({ error: problem })
    if (byEmail.get(email)) return res.status(409).json({ error: 'Email already registered' })
    const hash = await bcrypt.hash(password, 10)
    const id = uuid()
    // Checked again now that hashing is done: one invitation, one account.
    const result = db.transaction(() => {
      const link = findLink('invite', invite)
      if (!link && !isOpen()) return { status: 403, error: LINK_GONE }
      if (byEmail.get(email)) return { status: 409, error: 'Email already registered' }
      if (link) deleteLink.run(link.id)
      db.prepare('INSERT INTO teachers (id, email, name, password_hash) VALUES (?, ?, ?, ?)').run(id, email, name, hash)
    })()
    if (result) return res.status(result.status).json({ error: result.error })
    res.json(session(byId.get(id)))
  })

  // Lets the page say whether a link still works before anything is typed.
  app.post('/api/auth/link', (req, res) => {
    const kind = req.body?.kind === 'reset' ? 'reset' : 'invite'
    const link = findLink(kind, req.body?.token)
    if (!link) return res.status(410).json({ error: LINK_GONE })
    res.json({ kind, email: link.teacher_id ? byId.get(link.teacher_id)?.email : undefined })
  })

  app.post('/api/auth/reset', async (req, res) => {
    const { token, password } = req.body || {}
    if (!findLink('reset', token)) return res.status(410).json({ error: LINK_GONE })
    const problem = passwordProblem(password)
    if (problem) return res.status(400).json({ error: problem })
    const hash = await bcrypt.hash(password, 10)
    const link = findLink('reset', token)
    const teacher = link && byId.get(link.teacher_id)
    if (!teacher) return res.status(410).json({ error: LINK_GONE })
    if (teacher.is_suspended) return res.status(403).json({ error: 'This account has been suspended. Contact your administrator.' })
    db.transaction(() => {
      deleteLink.run(link.id)
      db.prepare('UPDATE teachers SET password_hash = ?, password_version = password_version + 1 WHERE id = ?').run(hash, teacher.id)
    })()
    attempts.clear(`account:${teacher.email}`)
    signOutEverywhere(teacher.id)
    res.json(session(byId.get(teacher.id)))
  })

  // ── Admin ─────────────────────────────────────────────────────────────────

  app.get('/api/admin/invites', requireAdmin, (req, res) => {
    res.json(db.prepare(`SELECT id, note, created_at, expires_at FROM account_links
      WHERE kind = 'invite' AND expires_at > ? ORDER BY created_at DESC, rowid DESC`).all(Date.now()))
  })

  app.post('/api/admin/invites', requireAdmin, (req, res) => {
    res.json(createLink('invite', { note: text(req.body?.note).slice(0, 100) || null }))
  })

  app.delete('/api/admin/invites/:id', requireAdmin, (req, res) => {
    const { changes } = db.prepare("DELETE FROM account_links WHERE id = ? AND kind = 'invite'").run(req.params.id)
    if (!changes) return res.status(404).json({ error: 'Invitation not found' })
    res.json({ ok: true })
  })

  app.post('/api/admin/teachers/:id/reset', requireAdmin, (req, res) => {
    const teacher = byId.get(req.params.id)
    if (!teacher || teacher.is_admin) return res.status(404).json({ error: 'Teacher not found' })
    res.json(createLink('reset', { teacher_id: teacher.id }))
  })
}
