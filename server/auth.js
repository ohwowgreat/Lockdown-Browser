import jwt from 'jsonwebtoken'
import { randomUUID } from 'node:crypto'

// The development secret is public (it is in the repository), so anyone could
// sign an admin token with it. Only `npm run dev` may use it.
const DEV_SECRET = 'examlock-dev-secret-change-in-prod'
const isDev = process.argv.includes('--dev')
const SECRET = process.env.JWT_SECRET || DEV_SECRET
if (SECRET === DEV_SECRET) {
  if (!isDev) {
    console.error([
      'JWT_SECRET is not set to a private value, so ExamLock will not start: anyone could forge an admin login.',
      'Set JWT_SECRET to a long random string and keep it the same across restarts. To generate one:',
      `  node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`,
    ].join('\n'))
    process.exit(1)
  }
  console.warn('Using the public development JWT secret. Do not run real exams on this server.')
}

export function signToken(payload) {
  return jwt.sign(payload, SECRET, { expiresIn: '30d' })
}

// Marks a browser that has signed in to an account. It opens nothing by itself:
// it only gives that browser its own count of wrong passwords.
export function signDevice(teacher_id) {
  return jwt.sign({ device: randomUUID(), teacher_id }, SECRET, { expiresIn: '365d' })
}
export function readDevice(token) {
  try {
    const { device, teacher_id } = jwt.verify(String(token || ''), SECRET)
    return device ? { id: device, teacher_id } : null
  } catch { return null }
}

export function verifyToken(token) {
  return jwt.verify(token, SECRET)
}

// The server registers a lookup so a valid token is still refused once its
// teacher has been suspended or deleted or got a new password, instead of
// working until it expires. Returns false, 'suspended', 'deleted' or
// 'password changed'.
let isBlocked = () => false
export function configureAuth(opts) {
  if (opts?.isBlocked) isBlocked = opts.isBlocked
}

// Resolves an Authorization header to a teacher payload, or to an error.
function authenticate(header) {
  if (!header?.startsWith('Bearer ')) return { status: 401, error: 'Not authenticated' }
  let teacher
  try { teacher = verifyToken(header.slice(7)) } catch { return { status: 401, error: 'Invalid or expired token' } }
  const blocked = isBlocked(teacher)
  if (blocked === 'suspended') return { status: 403, error: 'This account has been suspended. Contact your administrator.' }
  if (blocked === 'password changed') return { status: 401, error: 'Your password was changed. Sign in again.' }
  if (blocked) return { status: 401, error: 'This account no longer exists' }
  return { teacher }
}

export function requireAuth(req, res, next) {
  const r = authenticate(req.headers.authorization)
  if (r.error) return res.status(r.status).json({ error: r.error })
  req.teacher = r.teacher
  next()
}

export function requireAdmin(req, res, next) {
  const r = authenticate(req.headers.authorization)
  if (r.error) return res.status(r.status).json({ error: r.error })
  if (!r.teacher.is_admin) return res.status(403).json({ error: 'Admin access required' })
  req.teacher = r.teacher
  next()
}

// For transports without headers (Socket.IO). Teacher payload or null.
export function teacherFromToken(token) {
  return authenticate(token ? `Bearer ${token}` : '').teacher || null
}
