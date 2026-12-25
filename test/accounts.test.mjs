// Teacher accounts: invitations, password resets, and the limit on wrong
// passwords.
import jwt from 'jsonwebtoken'
import { io } from 'socket.io-client'
import { startServer, checker, api, registerTeacher, loginAdmin, createOpenExam, sql, sleep, ADMIN, PASSWORD } from './lib.mjs'
import { createLimiter } from '../server/limiter.js'

const t = checker()

t.section('Limiter')
{
  let now = 0
  const l = createLimiter(1000, () => now)
  l.add('a'); l.add('a')
  t.check('blocks at the maximum, for that key only', l.wait('a', 2) === 1000 && l.wait('b', 2) === 0)
  now = 400
  t.check('says how long is left', l.wait('a', 2) === 600)
  l.undo('a')
  t.check('an attempt can be taken back', l.wait('a', 2) === 0)
  l.add('a'); now = 1000
  t.check('opens again when the window ends', l.wait('a', 2) === 0)
}

t.section('Registering without a superadmin')
{
  const s = await startServer()
  const b = api(s.base)
  t.check('is open, or nobody could start', (await b.get('/api/auth/register')).body?.open === true && Boolean(await registerTeacher(b, 'first@x.com')))
  await s.stop()
}

let srv = await startServer({ admin: true })
const { dir } = srv
try {
  let a = api(srv.base)
  let ADMIN_TOKEN = await loginAdmin(a)
  const invite = async (note = '') => (await a.post('/api/admin/invites', { note }, ADMIN_TOKEN)).body
  const register = (email, token, password = PASSWORD) => a.post('/api/auth/register', { email, name: 'New', password, invite: token })
  const login = (email, password, device) => a.post('/api/auth/login', { email, password, device })

  t.section('Invitations')
  t.check('the page learns that registration is closed', (await a.get('/api/auth/register')).body?.open === false)
  t.check('no registering without an invitation', (await register('x@x.com')).status === 403)
  t.check('nor with a made-up one', (await register('x@x.com', 'made-up')).status === 403)
  const first = await invite('Kim')
  t.check('a valid link is recognised', (await a.post('/api/auth/link', { kind: 'invite', token: first.token })).status === 200)
  t.check('a short password is refused', (await register('kim@x.com', first.token, 'short')).status === 400)
  const kim = await register(' Kim@X.com ', first.token)
  t.check('the invitation still works after that', kim.status === 200 && kim.body.teacher.email === 'kim@x.com', kim.text)
  t.check('but only once', (await register('y@x.com', first.token)).status === 403 && (await a.post('/api/auth/link', { kind: 'invite', token: first.token })).status === 410)
  const second = await invite()
  t.check('an email that is taken does not use it up', (await register('kim@x.com', second.token)).status === 409)
  const both = await Promise.all([register('p1@x.com', second.token), register('p2@x.com', second.token)])
  t.check('two at the same time: one account', both.map(r => r.status).sort().join() === '200,403', both.map(r => r.status).join())
  const cancelled = await invite('Cancelled'), expired = await invite('Expired')
  const list = (await a.get('/api/admin/invites', ADMIN_TOKEN)).body
  t.check('the admin sees open invitations, without the links', list.map(i => i.note).join() === 'Expired,Cancelled' && !JSON.stringify(list).includes(cancelled.token))
  await a.del(`/api/admin/invites/${list[1].id}`, ADMIN_TOKEN)
  sql(srv, "UPDATE account_links SET expires_at = 1 WHERE note = 'Expired'")
  t.check('cancelled and expired ones are refused', (await register('z@x.com', cancelled.token)).status === 403 && (await register('z@x.com', expired.token)).status === 403)
  t.check('the database never holds a usable link', !JSON.stringify(sql(srv, 'SELECT * FROM account_links')).includes(expired.token))

  t.section('Password reset')
  const KIM = kim.body.token, kimId = kim.body.teacher.id
  const resetLink = async () => (await a.post(`/api/admin/teachers/${kimId}/reset`, {}, ADMIN_TOKEN)).body
  const exam = await createOpenExam(a, KIM)
  const feed = io(srv.base, { transports: ['websocket'] })
  let feedClosed = false
  feed.on('disconnect', () => { feedClosed = true })
  await new Promise(r => feed.on('connect', r))
  feed.emit('join_session', { session_id: exam.session_id, token: KIM })
  await sleep(150)
  const older = await resetLink(), link = await resetLink()
  t.check('a new link replaces the one before', (await a.post('/api/auth/reset', { token: older.token, password: 'new-password' })).status === 410)
  t.check('the link shows whose password it is', (await a.post('/api/auth/link', { kind: 'reset', token: link.token })).body?.email === 'kim@x.com')
  t.check('an invitation is not a reset link, nor the reverse', (await a.post('/api/auth/reset', { token: (await invite()).token, password: 'new-password' })).status === 410 && (await register('q@x.com', link.token)).status === 403)
  t.check('nothing changes until it is used', (await a.get('/api/exams', KIM)).status === 200)
  const reset = await a.post('/api/auth/reset', { token: link.token, password: 'new-password' })
  t.check('it sets the password and signs in', reset.status === 200 && (await a.get('/api/exams', reset.body.token)).body?.length === 1, reset.text)
  t.check('only the new password works', (await login('kim@x.com', PASSWORD)).status === 401 && (await login('kim@x.com', 'new-password')).status === 200)
  t.check('everyone signed in before is signed out', (await a.get('/api/exams', KIM)).status === 401)
  await sleep(150)
  t.check('and their live feed is closed', feedClosed)
  feed.close()
  t.check('the link works once', (await a.post('/api/auth/reset', { token: link.token, password: 'other-password' })).status === 410)
  await a.patch(`/api/admin/teachers/${kimId}/suspend`, { is_suspended: true }, ADMIN_TOKEN)
  t.check('a suspended teacher cannot get back in with one', (await a.post('/api/auth/reset', { token: (await resetLink()).token, password: 'new-password' })).status === 403)
  t.check('suspension is not told to somebody without the password', (await login('kim@x.com', 'wrong')).status === 401)
  await a.patch(`/api/admin/teachers/${kimId}/suspend`, { is_suspended: false }, ADMIN_TOKEN)
  const T = (await login('kim@x.com', 'new-password')).body.token
  const adminOnly = [await a.get('/api/admin/invites', T), await a.post('/api/admin/invites', {}, T), await a.post(`/api/admin/teachers/${kimId}/reset`, {}, T)]
  t.check('teachers cannot make links', adminOnly.every(r => r.status === 403))
  const adminId = sql(srv, 'SELECT id FROM teachers WHERE is_admin = 1')[0].id
  t.check('no reset link for the admin account', (await a.post(`/api/admin/teachers/${adminId}/reset`, {}, ADMIN_TOKEN)).status === 404)

  t.section('Wrong passwords')
  const { device } = (await login('kim@x.com', 'new-password')).body
  const guesses = await Promise.all(Array.from({ length: 25 }, () => login('kim@x.com', 'guess')))
  t.check('ten guesses, even all at once', guesses.filter(r => r.status === 401).length === 10 && guesses.filter(r => r.status === 429).length === 15, guesses.map(r => r.status).join())
  const blocked = await login('KIM@x.com', 'new-password')
  t.check('then a wait, also with the right password', blocked.status === 429 && /Try again in 1[45] minutes/.test(blocked.body.error) && Number(blocked.headers.get('retry-after')) > 800, blocked.text)
  t.check('the teacher still gets in on their own browser', (await login('kim@x.com', 'new-password', device)).status === 200)
  t.check('somebody signed in stays signed in', (await a.get('/api/exams', T)).status === 200)
  const p1 = both.find(r => r.status === 200).body
  t.check('a browser known for another account gets no extra guesses', (await login('kim@x.com', 'new-password', p1.device)).status === 429)
  const own = []
  for (let i = 0; i < 11; i++) own.push((await login('kim@x.com', 'guess', device)).status)
  t.check('a known browser has a limit too', own.slice(0, 10).every(s => s === 401) && own[10] === 429, own.join())
  const nobody = await Promise.all(Array.from({ length: 11 }, () => login('nobody@x.com', 'guess')))
  t.check('an unknown email behaves the same', nobody.filter(r => r.status === 429).length === 1 && nobody[0].text === guesses.find(r => r.status === 401).text)
  await a.post('/api/auth/reset', { token: (await resetLink()).token, password: 'third-password' })
  t.check('a password reset ends the wait', (await login('kim@x.com', 'third-password')).status === 200)
  t.check('the browser mark is not a login', (await a.get('/api/exams', device)).status === 401)
  const odd = await Promise.all([{}, { email: 5, password: 'x' }, { email: 'kim@x.com', password: { a: 1 } }].map(b => a.post('/api/auth/login', b)))
  t.check('malformed logins are refused, not errors', odd.every(r => r.status === 400), odd.map(r => r.status).join())

  t.section('After the update, and a forgotten admin password')
  const p1Token = jwt.sign({ id: p1.teacher.id, email: p1.teacher.email, name: 'New', is_admin: false }, 'examlock-test-secret')
  const me = await a.get('/api/auth/me', p1Token)
  t.check('teachers signed in before the update stay signed in', me.status === 200 && Boolean(me.body.device))
  await srv.stop({ keep: true })
  srv = await startServer({ admin: true, dir, env: { ADMIN_PASSWORD: 'changed-admin-pw' } })
  a = api(srv.base)
  t.check('ADMIN_PASSWORD alone does not change it', (await login(ADMIN.email, ADMIN.password)).status === 200)
  await srv.stop({ keep: true })
  srv = await startServer({ admin: true, dir, env: { ADMIN_PASSWORD: 'changed-admin-pw', RESET_ADMIN_PASSWORD: '1' } })
  a = api(srv.base)
  t.check('with RESET_ADMIN_PASSWORD=1 it does', (await login(ADMIN.email, 'changed-admin-pw')).status === 200 && (await login(ADMIN.email, ADMIN.password)).status === 401)
  t.check('and signs the admin out elsewhere', (await a.get('/api/admin/stats', ADMIN_TOKEN)).status === 401)
  t.check('the log does not show the password', !srv.log().includes('changed-admin-pw') && !srv.log().includes(ADMIN.email))
} finally {
  await srv.stop()
}
process.exit(t.done('accounts') ? 1 : 0)
