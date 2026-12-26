// Socket.IO access checks: who may join the live monitor feed, what students
// can and cannot receive, and who may pause a student.
import { io } from 'socket.io-client'
import { startServer, checker, api, registerTeacher, createOpenExam, joinAs, submit, sql, loginAdmin, sleep, SHORT, MC } from './lib.mjs'

const MONITOR_EVENTS = ['student_joined', 'student_violation', 'student_note', 'student_brief_exit', 'student_env', 'student_keystrokes', 'submission', 'student_left']

const srv = await startServer({ admin: true })
const a = api(srv.base)
const t = checker()
const sockets = []

// A socket that records everything it receives.
function sock(label, opts = {}) {
  const s = io(srv.base, { transports: ['websocket'], ...opts })
  s.label = label
  s.received = []
  s.onAny((ev, payload) => s.received.push({ ev, payload }))
  s.got = ev => s.received.filter(r => r.ev === ev)
  sockets.push(s)
  return s
}
// Ends a connection the way a reloaded or closed page does. `disconnect()`
// also says goodbye first, and Socket.IO drops messages that reach a busy
// server in the same batch as that.
function leavePage(s) {
  s.io.reconnection(false)
  s.io.engine.close()
}
// The server writes to disk before it answers, which can stall on a busy
// machine, so wait for the answer itself. A fixed sleep is only for checking
// that nothing happens.
const until = async (fn, ms = 5000) => { for (const end = Date.now() + ms; !fn() && Date.now() < end;) await sleep(20) }
const connected = s => new Promise(r => (s.connected ? r() : s.once('connect', r)))

try {
  const T1 = await registerTeacher(a, 's1@x.com')
  const T2 = await registerTeacher(a, 's2@x.com')
  const { session_id: SID } = await createOpenExam(a, T1, {
    title: 'Sock',
    questions: [MC('q1', '2+2?', ['3', '4'], 1), SHORT('q2', 'Why?')],
  })

  const owner = sock('owner')
  const noTok = sock('no token')
  const other = sock('other teacher')
  const badTok = sock('garbage token')
  await Promise.all(sockets.map(connected))

  owner.emit('join_session', { session_id: SID, token: T1 })
  noTok.emit('join_session', { session_id: SID })
  other.emit('join_session', { session_id: SID, token: T2 })
  badTok.emit('join_session', { session_id: SID, token: 'not.a.jwt' })
  await sleep(300)

  // Students identify themselves in the handshake, not in events. They connect
  // after the owner is in the teacher room so the owner sees the joins.
  const asStudent = (session_id, student_name, student_key) => ({ auth: { role: 'student', session_id, student_name, student_key } })
  const adaKey = await joinAs(a, SID, 'Ada')
  const bobKey = await joinAs(a, SID, 'Bob')
  const ada = sock('student Ada', asStudent(SID, 'Ada', adaKey))
  const bob = sock('student Bob', asStudent(SID, 'Bob', bobKey))
  const ghost = sock('student in unknown session', asStudent('no-such-session', 'Ghost', adaKey))
  const imposter = sock('Bob without his key', asStudent(SID, 'Bob', adaKey))
  await connected(imposter)
  imposter.emit('violation', { count: 9 })
  const legacy = sock('legacy student_join emitter')
  await Promise.all([ada, bob, ghost, legacy].map(connected))
  legacy.emit('student_join', { session_id: SID, student_name: 'Legacy' })
  await until(() => owner.got('student_joined').length === 2)
  await sleep(300)

  // Bob's events. The payload names Ada on purpose: the server must ignore it.
  bob.emit('violation', { session_id: SID, student_name: 'Ada', count: 0, reason: 'Exited fullscreen' })
  bob.emit('env', { detail: 'More than one display connected' })
  bob.emit('note', { action: 'copied text' })
  bob.emit('note', { action: 'pasted text', question_id: 'q2', paste_text: 'x'.repeat(5000) })
  bob.emit('note', { action: 'pasted text', question_id: 'q1', paste_text: 'Outside a written answer' })
  bob.emit('brief_exit', { reason: 'Exited fullscreen' })
  bob.emit('keystrokes', { keys: [{ key: 'h' }, { key: 'i' }] })
  // Sockets with no student identity: nothing should come of these.
  ghost.emit('violation', { count: 9 })
  noTok.emit('violation', { session_id: SID, student_name: 'Ada', count: 9 })
  legacy.emit('violation', { session_id: SID, student_name: 'Legacy', count: 9 })
  await submit(a, { session_id: SID, student_name: 'Bob', student_key: bobKey, answers: { q1: 1 }, violations: 0 })
  await until(() => owner.got('student_keystrokes').length && owner.got('submission').length)
  await sleep(300)

  // Unauthorized pause attempts, then the owner's real one.
  noTok.emit('set_pause', { session_id: SID, student_name: 'Ada', paused: true })
  other.emit('set_pause', { session_id: SID, student_name: 'Ada', paused: true })
  ada.emit('set_pause', { session_id: SID, student_name: 'Bob', paused: true })
  await sleep(300)
  const pausesBeforeOwner = ada.got('pause_state').length
  owner.emit('set_pause', { session_id: SID, student_name: 'Ada', paused: true })
  await until(() => owner.got('pause_state').length && ada.got('pause_state').length)
  bob.disconnect()
  await until(() => owner.got('student_left').length)

  t.section('A reload resets nothing')
  t.check('the violation number is the server\'s, not the browser\'s', owner.got('student_violation')[0]?.payload?.count === 1)
  t.check('a submission cannot lower the violation count', owner.got('submission')[0]?.payload?.violations === 1)
  const seenBefore = owner.received.length
  leavePage(ada)
  await until(() => owner.received.length > seenBefore)
  const ada2 = sock('Ada after a reload', asStudent(SID, 'Ada', adaKey))
  await connected(ada2)
  await until(() => ada2.got('student_state').length && owner.received.length > seenBefore + 1)
  t.check('Ada is still paused', ada2.got('student_state')[0]?.payload?.paused === true, JSON.stringify(ada2.received))
  t.check('the monitor sees her leave and come back', owner.received.slice(seenBefore).map(r => r.ev).join() === 'student_left,student_joined', owner.received.slice(seenBefore).map(r => r.ev).join())
  owner.emit('set_pause', { session_id: SID, student_name: 'Ada', paused: false })
  ada2.emit('violation', { reason: 'one' })
  ada2.emit('violation', { reason: 'two' })
  await until(() => ada2.got('student_state').length === 3)
  leavePage(ada2)
  const ada3 = sock('Ada after another reload', asStudent(SID, 'Ada', adaKey))
  await connected(ada3)
  ada3.emit('violation', { count: 1, reason: 'three' })
  await until(() => ada3.got('student_state').length === 2)
  t.check('Ada is told she has 2 violations and no pause', ada3.got('student_state')[0]?.payload?.violations === 2 && ada3.got('student_state')[0].payload.paused === false, JSON.stringify(ada3.received))
  t.check('the next one is number 3', owner.got('student_violation').at(-1)?.payload?.count === 3)
  // The checks below are about the first part of the test.
  owner.received.length = seenBefore
  sql(srv, "DELETE FROM events WHERE student_name = 'Ada' AND type = 'violation'")

  t.section('Owner monitor socket')
  t.check('owner is not denied', owner.got('join_denied').length === 0)
  t.check('owner sees exactly the two real joins', owner.got('student_joined').map(r => r.payload.student_name).sort().join() === 'Ada,Bob', owner.got('student_joined').map(r => r.payload.student_name).join())
  t.check('owner sees one violation', owner.got('student_violation').length === 1, String(owner.got('student_violation').length))
  t.check('violation is attributed to Bob, not the spoofed name', owner.got('student_violation')[0]?.payload?.student_name === 'Bob')
  t.check('violation carries its reason', owner.got('student_violation')[0]?.payload?.reason === 'Exited fullscreen')
  t.check('owner sees the environment flag', owner.got('student_env')[0]?.payload?.detail === 'More than one display connected')
  const notes = owner.got('student_note').map(r => r.payload)
  t.check('legacy copy notes carry no clipboard text', notes.length === 3 && notes[0]?.action === 'copied text' && notes[0]?.paste_text === null)
  t.check('only the written answer keeps bounded clipboard text', notes[1]?.paste_text === 'x'.repeat(4095) + '…' && notes[2]?.paste_text === null)
  t.check('owner sees the brief exit', owner.got('student_brief_exit')[0]?.payload?.reason === 'Exited fullscreen')
  t.check('owner sees keystrokes', owner.got('student_keystrokes').length === 1)
  t.check('owner sees the submission with answers', owner.got('submission')[0]?.payload?.answers?.q1 === 1)
  t.check('owner sees pause_state', owner.got('pause_state').length === 1)
  t.check('owner sees Bob leave', owner.got('student_left')[0]?.payload?.student_name === 'Bob')

  for (const s of [noTok, other, badTok]) {
    t.section(s.label)
    t.check(`${s.label}: told join_denied`, s.got('join_denied').length === 1)
    t.check(`${s.label}: receives no monitor events`, MONITOR_EVENTS.every(ev => s.got(ev).length === 0), s.received.map(r => r.ev).join())
    t.check(`${s.label}: receives no pause_state`, s.got('pause_state').length === 0)
  }

  t.section('Student Ada')
  t.check('Ada receives no monitor events', MONITOR_EVENTS.every(ev => ada.got(ev).length === 0), ada.received.map(r => r.ev).join())
  t.check('Ada never saw Bob\'s answers', !JSON.stringify(ada.received).includes('"answers"'))
  t.check('unauthorized set_pause attempts were ignored', pausesBeforeOwner === 0, `${pausesBeforeOwner} early pause_state`)
  t.check('Ada receives the owner\'s pause_state', ada.got('pause_state').length === 1 && ada.got('pause_state')[0].payload.paused === true)

  const { body: events } = await a.get(`/api/sessions/${SID}/events`, T1)
  t.check('exactly one paused event was logged', events.filter(e => e.type === 'paused').length === 1)
  const pastes = events.filter(e => e.paste_text !== null)
  t.check('the written-answer paste is stored with the live timestamp', pastes.length === 1 && pastes[0].at === notes[1]?.at && pastes[0].paste_text === notes[1]?.paste_text)
  t.check('other teachers cannot read the stored paste', (await a.get(`/api/sessions/${SID}/events`, T2)).status === 404)

  t.section('Brief exits in the export')
  t.check('brief exit logged under its own type', events.some(e => e.type === 'brief_exit' && e.student_name === 'Bob'))
  const { text: csv } = await a.get(`/api/sessions/${SID}/export.csv`, T1)
  const lines = csv.split('\n')
  const csvCells = line => line?.match(/"(?:[^"]|"")*"/g) || []
  const header = csvCells(lines[0])
  const bobRow = csvCells(lines.find(l => l.startsWith('"Bob"')))
  t.check('CSV has a Brief Exits column', header.includes('"Brief Exits"'))
  t.check('CSV counts Bob\'s brief exit', bobRow[header.indexOf('"Brief Exits"')] === '"1"', bobRow[header.indexOf('"Brief Exits"')])
  t.check('CSV counts Bob\'s environment flag', bobRow[header.indexOf('"Environment Flags"')] === '"1"', bobRow[header.indexOf('"Environment Flags"')])
  t.check('the CSV counts clipboard events without exporting the captured text', bobRow[header.indexOf('"Copy/Paste Events"')] === '"3"' && !csv.includes(notes[1]?.paste_text))
  t.check('violation detail includes the reason', events.some(e => e.type === 'violation' && e.detail.includes('Exited fullscreen')))
  t.check('env event logged under its own type', events.some(e => e.type === 'env' && e.student_name === 'Bob'))

  t.section('Unidentified sockets')
  t.check('unknown-session student was never logged as joined', !events.some(e => e.student_name === 'Ghost'))
  t.check('legacy student_join emitter was ignored', !events.some(e => e.student_name === 'Legacy'))
  t.check('no violation logged under a spoofed or foreign name', events.filter(e => e.type === 'violation').length === 1 && events.find(e => e.type === 'violation').student_name === 'Bob')

  t.section('Malformed messages cannot stop the server')
  const bad = [null, 0, 'text', [], { session_id: {}, token: {} }, { reason: { toString: 1 }, detail: { toString: 1 }, keys: [null] }]
  const badHandshake = sock('bad handshake', { auth: { role: 'student', session_id: { toString: 1 }, student_name: 'X' } })
  const vandal = sock('vandal')
  const badStudent = sock('misbehaving student', asStudent(SID, 'Ada', adaKey))
  await Promise.all([badHandshake, vandal, badStudent].map(connected))
  for (const s of [vandal, badStudent]) {
    for (const ev of ['join_session', 'violation', 'env', 'note', 'brief_exit', 'set_pause', 'keystrokes']) {
      s.emit(ev)
      for (const payload of bad) s.emit(ev, payload)
    }
  }
  await sleep(500)
  t.check('server still answers', await a.get(`/api/sessions/${SID}`, T1).then(r => r.status === 200, () => false), srv.log().slice(-400))
  t.check('the other sockets stayed connected', owner.connected && vandal.connected)

  t.section('Deleting an exam while a student is connected')
  const doomed = await createOpenExam(a, T1, { title: 'Doomed' })
  const eve = sock('Eve', asStudent(doomed.session_id, 'Eve', await joinAs(a, doomed.session_id, 'Eve')))
  await connected(eve)
  await a.del(`/api/exams/${doomed.id}`, T1)
  eve.emit('violation', { reason: 'late' })
  await sleep(100)
  eve.disconnect()
  await sleep(200)
  t.check('leaves no records behind', sql(srv, 'SELECT * FROM events WHERE session_id = ?', doomed.session_id).length === 0)

  t.section('Suspended teacher cannot join the live feed')
  const ADMIN_TOKEN = await loginAdmin(a)
  const { body: teachers } = await a.get('/api/admin/teachers', ADMIN_TOKEN)
  const t1 = teachers.find(x => x.email === 's1@x.com')
  await a.patch(`/api/admin/teachers/${t1.id}/suspend`, { is_suspended: true }, ADMIN_TOKEN)
  const late = sock('owner after suspension')
  await connected(late)
  late.emit('join_session', { session_id: SID, token: T1 })
  await until(() => late.got('join_denied').length)
  t.check('suspended owner is denied', late.got('join_denied').length === 1)
} finally {
  sockets.forEach(s => s.disconnect())
  await srv.stop()
}
process.exit(t.done('socket') ? 1 : 0)
