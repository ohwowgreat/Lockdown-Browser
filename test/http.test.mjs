// HTTP-level checks: student payload shape, session ownership, CSV export.
import { spawnSync } from 'node:child_process'
import { ROOT, startServer, checker, api, registerTeacher, createOpenExam, joinAs, submit, sql, loginAdmin, PASSWORD, MC, SHORT } from './lib.mjs'

const srv = await startServer({ admin: true })
const a = api(srv.base)
const t = checker()
try {
  const T1 = await registerTeacher(a, 't1@x.com')
  const T2 = await registerTeacher(a, 't2@x.com')
  const { id, code, session_id: SID } = await createOpenExam(a, T1, {
    title: 'Smoke Exam',
    questions: [MC('q1', '2+2?', ['3', '4'], 1), SHORT('q2', 'Name a colour')],
  })

  t.section('Student payload (join by code)')
  const lookup = await a.get(`/api/exams/code/${code}`)
  t.check('the code alone finds the exam', lookup.status === 200 && lookup.body?.active_session_id === SID, lookup.text)
  t.check('the code alone does not show the questions', !lookup.text.includes('2+2?') && !lookup.text.includes('"questions"'), lookup.text)
  const joined = await a.post(`/api/sessions/${SID}/students`, { student_name: 'Pia', student_key: 'p'.repeat(20) })
  t.check('joining succeeds', joined.status === 200, joined.text)
  t.check('joining is on record even if the exam page never connects', (await a.get(`/api/sessions/${SID}/events`, T1)).body.some(e => e.type === 'joined' && e.student_name === 'Pia' && e.detail?.startsWith('IP ')))
  t.check('payload has no answer key', !joined.text.includes('"correct"'))
  t.check('payload has no teacher id', !joined.text.includes('"teacher_id"'))
  t.check('payload keeps options', joined.body?.exam?.questions?.[0]?.options?.length === 2)
  t.check('payload keeps settings', typeof joined.body?.exam?.settings === 'object')
  t.check('payload keeps active session id', joined.body?.exam?.active_session_id === SID)
  const teacherView = await a.get(`/api/exams/${id}`, T1)
  t.check('teacher view still has the answer key', teacherView.text.includes('"correct"'))
  const { body: closed } = await a.post('/api/exams', { title: 'Closed', questions: [MC('c1', '?', ['a', 'b'], 0)], time_limit: 0 }, T1)
  t.check('closed exam refuses join', (await a.get(`/api/exams/code/${closed.code}`)).status === 400)
  t.check('unknown code is 404', (await a.get('/api/exams/code/NOPE00')).status === 404)

  t.section('Session ownership')
  for (const r of ['', '/submissions', '/events', '/export.csv']) {
    t.check(`other teacher on session${r} gets 404`, (await a.get(`/api/sessions/${SID}${r}`, T2)).status === 404)
    t.check(`owner on session${r} gets 200`, (await a.get(`/api/sessions/${SID}${r}`, T1)).status === 200)
  }
  t.check('bogus session id gets 404', (await a.get('/api/sessions/nope/events', T1)).status === 404)
  t.check('no token gets 401', (await a.get(`/api/sessions/${SID}/export.csv`)).status === 401)
  t.check('other teacher cannot read the exam', (await a.get(`/api/exams/${id}`, T2)).status === 404)

  t.section('Submission and CSV export')
  const adaKey = await joinAs(a, SID, 'Ada')
  const sub = await submit(a, { session_id: SID, student_name: 'Ada', student_key: adaKey, answers: { q1: 1, q2: 'blue' }, violations: 0 })
  t.check('submission accepted', sub.status === 200 && Boolean(sub.body?.id), JSON.stringify(sub.body))
  const csv = await a.get(`/api/sessions/${SID}/export.csv`, T1)
  t.check('CSV grades multiple choice server-side', csv.text.includes('4 [CORRECT]'))
  t.check('CSV has the score column', csv.text.includes('"1/1"'))
  t.check('CSV filename comes from the exam title', /filename="Smoke_Exam_results\.csv"/.test(csv.headers.get('content-disposition') || ''))
  t.check('CSV includes the short answer', csv.text.includes('"blue"'))

  t.section('Submissions are idempotent per student')
  const again = await submit(a, { session_id: SID, student_name: 'Ada', student_key: adaKey, answers: { q1: 0 }, violations: 3 })
  t.check('repeat returns the original id', again.status === 200 && again.body?.id === sub.body.id, JSON.stringify(again.body))
  t.check('repeat is marked duplicate', again.body?.duplicate === true)
  const { body: subs } = await a.get(`/api/sessions/${SID}/submissions`, T1)
  t.check('only one row stored', subs.length === 1, String(subs.length))
  t.check('first answers kept', subs[0].answers.q1 === 1)
  const { body: events } = await a.get(`/api/sessions/${SID}/events`, T1)
  t.check('duplicate attempt is logged for the teacher', events.some(e => e.type === 'duplicate_submission' && e.student_name === 'Ada'))
  t.check('missing fields rejected', (await a.post('/api/submissions', { answers: {} })).status === 400)

  t.section('A name belongs to the student who joined with it')
  const students = `/api/sessions/${SID}/students`
  const KEY = 'k'.repeat(20), OTHER = 'o'.repeat(20)
  t.check('spaces in the name are tidied', (await a.post(students, { student_name: '  Sam   Lee ', student_key: KEY })).body?.student_name === 'Sam Lee')
  t.check('same key may rejoin', (await a.post(students, { student_name: 'Sam Lee', student_key: KEY })).status === 200)
  t.check('another key is refused', (await a.post(students, { student_name: 'Sam Lee', student_key: OTHER })).status === 409)
  t.check('joining needs a name and a key', (await a.post(students, { student_name: ' ', student_key: KEY })).status === 400 && (await a.post(students, { student_name: 'X' })).status === 400)
  const steal = { session_id: SID, student_name: 'Sam Lee', answers: { q2: 'stolen' }, violations: 0 }
  t.check('submitting with another key is refused', (await a.post('/api/submissions', { ...steal, student_key: OTHER })).status === 403)
  t.check('submitting with no key is refused', (await a.post('/api/submissions', steal)).status === 403)
  t.check('submitting without joining is refused', (await a.post('/api/submissions', { ...steal, student_name: 'Nobody', student_key: KEY })).status === 403)
  t.check('the real student can still submit', (await a.post('/api/submissions', { ...steal, answers: { q2: 'mine' }, student_key: KEY })).status === 200)
  t.check('their answers are the ones stored', (await a.get(`/api/sessions/${SID}/submissions`, T1)).body.find(s => s.student_name === 'Sam Lee')?.answers.q2 === 'mine')
  t.check('joining again after submitting is refused', (await a.post(students, { student_name: 'Sam Lee', student_key: KEY })).status === 409)
  t.check('a closed exam cannot be joined', (await a.post(`/api/sessions/${(await a.get(`/api/exams/${closed.id}`, T1)).body.active_session_id}/students`, { student_name: 'Sam', student_key: KEY })).status === 400)
  t.check('saving an exam that is gone fails', (await a.put('/api/exams/nope', { title: 'x', questions: [] }, T1)).status === 404)

  t.section('Late work is kept and marked')
  {
    const late = await createOpenExam(a, T1, { title: 'Late', time_limit: 30 })
    const S = late.session_id, MIN = 60_000
    const join = (student_name, student_key) => a.post(`/api/sessions/${S}/students`, { student_name, student_key })
    const lateOf = async name => (await a.get(`/api/sessions/${S}/submissions`, T1)).body.find(s => s.student_name === name)?.late
    const setDeadline = (name, ago) => sql(srv, 'UPDATE session_students SET deadline_at = ? WHERE session_id = ? AND student_name = ?', Date.now() - ago, S, name)
    const key = 'late-key-'.repeat(3)

    const left = (await join('Ontime', key)).body.time_left_ms
    t.check('joining returns the time left', left > 29.9 * MIN && left <= 30 * MIN, String(left))
    setDeadline('Ontime', -10 * MIN)
    const again = (await join('Ontime', key)).body.time_left_ms
    t.check('rejoining does not restart the clock', again > 9 * MIN && again <= 10 * MIN, String(again))
    await submit(a, { session_id: S, student_name: 'Ontime', student_key: key, answers: { q1: 1 } })
    t.check('work in time is not marked', (await lateOf('Ontime')) === null, await lateOf('Ontime'))

    await join('Slow', key); setDeadline('Slow', 1.5 * MIN)
    await submit(a, { session_id: S, student_name: 'Slow', student_key: key, answers: { q1: 1 } })
    t.check('a slow connection is allowed for', (await lateOf('Slow')) === null, await lateOf('Slow'))

    await join('Over', key); setDeadline('Over', 12.5 * MIN)
    const over = await submit(a, { session_id: S, student_name: 'Over', student_key: key, answers: { q1: 1 } })
    t.check('work after the time limit is kept and marked', over.status === 200 && (await lateOf('Over')) === '12 min over time', await lateOf('Over'))

    const shut = await joinAs(a, S, 'Shut')
    await joinAs(a, S, 'Quick').then(async k => {
      await a.patch(`/api/exams/${late.id}/active`, { is_active: false }, T1)
      await submit(a, { session_id: S, student_name: 'Quick', student_key: k, answers: {} })
    })
    t.check('work handed in as the exam closes is not marked', (await lateOf('Quick')) === null, await lateOf('Quick'))
    sql(srv, 'UPDATE sessions SET ended_at = ? WHERE id = ?', Date.now() - 5.5 * MIN, S)
    await submit(a, { session_id: S, student_name: 'Shut', student_key: shut, answers: {} })
    t.check('work after the exam closed is kept and marked', (await lateOf('Shut')) === '5 min after the exam closed', await lateOf('Shut'))
    const { text } = await a.get(`/api/sessions/${S}/export.csv`, T1)
    t.check('the CSV shows it', text.includes('"Late"') && text.includes('"12 min over time"'))
  }

  t.section('Saved answers, a new device, and handing in for a student')
  {
    const ex = await createOpenExam(a, T1, { title: 'Drafts', questions: [SHORT('q', 'Why?')], time_limit: 30 })
    const S = ex.session_id, OLD = 'old-device-'.repeat(3), NEW = 'new-device-'.repeat(3)
    const join = (student_name, student_key) => a.post(`/api/sessions/${S}/students`, { student_name, student_key })
    const save = (student_name, student_key, q) => a.put(`/api/sessions/${S}/draft`, { student_name, student_key, answers: { q } })
    const teacher = (action, student_name, tok = T1) => a.post(`/api/sessions/${S}/students/${action}`, { student_name }, tok)
    const stored = async name => (await a.get(`/api/sessions/${S}/submissions`, T1)).body.filter(s => s.student_name === name)

    await join('Mia', OLD)
    t.check('answers can be saved', (await save('Mia', OLD, 'half')).status === 200)
    t.check('saving needs the right key', (await save('Mia', NEW, 'stolen')).status === 403)
    t.check('saving needs answers', (await a.put(`/api/sessions/${S}/draft`, { student_name: 'Mia', student_key: OLD })).status === 400)
    t.check('saving is not submitting', (await stored('Mia')).length === 0)
    t.check('another device is refused at first', (await join('Mia', NEW)).status === 409)
    t.check('another teacher cannot release the name', (await teacher('release', 'Mia', T2)).status === 404)
    t.check('nor can someone who is not logged in', (await teacher('release', 'Mia', undefined)).status !== 404 && (await a.post(`/api/sessions/${S}/students/release`, { student_name: 'Mia' })).status === 401)
    t.check('the old device still works after a release', (await teacher('release', 'Mia')).status === 200 && (await save('Mia', OLD, 'more')).status === 200)
    sql(srv, 'UPDATE session_students SET deadline_at = ? WHERE session_id = ?', Date.now() + 10 * 60_000, S)
    const moved = await join('Mia', NEW)
    t.check('the new device gets the saved answers', moved.status === 200 && moved.body.saved_answers?.q === 'more' && moved.body.new_device === true, moved.text)
    t.check('and the time that was left', moved.body.time_left_ms > 9 * 60_000 && moved.body.time_left_ms <= 10 * 60_000, String(moved.body.time_left_ms))
    t.check('the old device can no longer save or submit', (await save('Mia', OLD, 'x')).status === 403 && (await a.post('/api/submissions', { session_id: S, student_name: 'Mia', student_key: OLD, answers: {} })).status === 403)
    t.check('the release was for one move', (await join('Mia', OLD)).status === 409)
    await submit(a, { session_id: S, student_name: 'Mia', student_key: NEW, answers: { q: 'done' } })
    t.check('after submitting, saving is refused and the copy is gone', (await save('Mia', NEW, 'x')).status === 409 && sql(srv, "SELECT draft FROM session_students WHERE session_id = ? AND student_name = 'Mia'", S)[0].draft === null)

    await join('Ned', OLD)
    t.check('nothing to hand in without saved answers', (await teacher('hand-in', 'Ned')).status === 404)
    await save('Ned', OLD, 'as far as I got')
    t.check('another teacher cannot hand in', (await teacher('hand-in', 'Ned', T2)).status === 404)
    t.check('the teacher can hand in saved answers', (await teacher('hand-in', 'Ned')).status === 200)
    const [handed] = await stored('Ned')
    t.check('they are stored and marked', handed?.answers.q === 'as far as I got' && handed.from_draft === 1, JSON.stringify(handed))
    t.check('handing in twice is refused', (await teacher('hand-in', 'Ned')).status === 409)
    await submit(a, { session_id: S, student_name: 'Ned', student_key: OLD, answers: { q: 'finished offline' } })
    const ned = await stored('Ned')
    t.check('the student\'s own submission replaces it', ned.length === 1 && ned[0].answers.q === 'finished offline' && ned[0].from_draft === 0, JSON.stringify(ned))
    const repeat = await submit(a, { session_id: S, student_name: 'Ned', student_key: OLD, answers: { q: 'again' } })
    t.check('and then stands', repeat.body?.duplicate === true && (await stored('Ned'))[0].answers.q === 'finished offline')

    await join('Lou', OLD)
    await save('Lou', OLD, 'in time')
    sql(srv, "UPDATE session_students SET draft_at = ?, deadline_at = ? WHERE session_id = ? AND student_name = 'Lou'", Date.now() - 20 * 60_000, Date.now() - 15 * 60_000, S)
    await teacher('hand-in', 'Lou')
    t.check('answers saved in time are not late when handed in later', (await stored('Lou'))[0].late === null, (await stored('Lou'))[0].late)
  }

  t.section('The CSV does not run student answers as formulas')
  {
    const ex = await createOpenExam(a, T1, { questions: [SHORT('q', 'n')] })
    const cases = { '=HYPERLINK("http://x")': '=1+1', Plus: '+cmd', At: '@SUM(1)', Minus: '-2+3', Number: '-5', Decimal: '+3.14', Word: 'a=b' }
    for (const [student_name, q] of Object.entries(cases)) await submit(a, { session_id: ex.session_id, student_name, answers: { q } })
    const { text } = await a.get(`/api/sessions/${ex.session_id}/export.csv`, T1)
    t.check('no cell starts like a formula', !/(^|,)"([=@]|[+-](?!\d+([.,]\d+)?"))/m.test(text), text)
    t.check('the answers are still readable', ['"\'=1+1"', '"\'+cmd"', '"\'@SUM(1)"', '"\'-2+3"', '"\'=HYPERLINK(""http://x"")"'].every(c => text.includes(c)), text)
    t.check('numbers and ordinary text are untouched', ['"-5"', '"+3.14"', '"a=b"'].every(c => text.includes(c)), text)
  }

  t.section('Deleting removes the student data')
  {
    const rows = sid => ['submissions', 'events', 'session_students'].map(tb => sql(srv, `SELECT COUNT(*) AS n FROM ${tb} WHERE session_id = ?`, sid)[0].n)
    const gone = await createOpenExam(a, T1, { title: 'Gone' })
    await submit(a, { session_id: gone.session_id, student_name: 'Del', answers: { q1: 1 } })
    const before = rows(gone.session_id)
    await a.del(`/api/exams/${gone.id}`, T2)
    t.check('another teacher cannot delete it', rows(gone.session_id).join() === before.join() && before.every(n => n > 0), before.join())
    const others = rows(SID).join()
    await a.del(`/api/exams/${gone.id}`, T1)
    t.check('submissions, activity and names are gone', rows(gone.session_id).join() === '0,0,0', rows(gone.session_id).join())
    t.check('the sitting is gone', sql(srv, 'SELECT * FROM sessions WHERE exam_id = ?', gone.id).length === 0)
    t.check('other exams keep theirs', rows(SID).join() === others && !others.startsWith('0'), others)
  }

  t.section('One-time cleanup of data left by exams deleted earlier')
  {
    let s = await startServer(), b = api(s.base)
    const { dir } = s
    const restart = async () => { await s.stop({ keep: true }); s = await startServer({ dir }); b = api(s.base) }
    try {
      const tok = await registerTeacher(b, 'c@x.com')
      const kept = await createOpenExam(b, tok, { title: 'Kept' })
      await submit(b, { session_id: kept.session_id, student_name: 'Old sitting', answers: { q1: 1 } })
      await b.patch(`/api/exams/${kept.id}/active`, { is_active: false }, tok)
      const { body: { session_id: second } } = await b.patch(`/api/exams/${kept.id}/active`, { is_active: true }, tok)
      await submit(b, { session_id: second, student_name: 'New sitting', answers: { q1: 1 } })
      // Deletes the way the old version did: only the exam row.
      const oldDelete = async title => {
        const ex = await createOpenExam(b, tok, { title })
        await submit(b, { session_id: ex.session_id, student_name: 'Left behind', answers: { q1: 1 } })
        sql(s, 'DELETE FROM exams WHERE id = ?', ex.id)
        return ex.session_id
      }
      const count = sid => [...['submissions', 'events', 'session_students'].map(tb => sql(s, `SELECT COUNT(*) AS n FROM ${tb} WHERE session_id = ?`, sid)[0].n), sql(s, 'SELECT COUNT(*) AS n FROM sessions WHERE id = ?', sid)[0].n].join()
      const orphan = await oldDelete('Orphan')
      const [keptBefore, secondBefore] = [count(kept.session_id), count(second)]
      t.check('the old way of deleting left data', count(orphan) === '1,2,1,1', count(orphan))
      sql(s, 'DELETE FROM _migrations')   // as in a database from before the cleanup
      await restart()
      t.check('the next start removes it', count(orphan) === '0,0,0,0', count(orphan))
      t.check('past and current sittings of existing exams are untouched', count(kept.session_id) === keptBefore && count(second) === secondBefore && keptBefore === '1,2,1,1', `${count(kept.session_id)} ${count(second)}`)
      t.check('the log says what was removed, without names', /Removed data left by deleted exams: 1 sittings, 1 submissions, 2 activity records, 1 names/.test(s.log()) && !s.log().includes('Left behind'), s.log())
      const later = await oldDelete('Later')
      await restart()
      t.check('it runs only once', count(later) === '1,2,1,1' && !s.log().includes('Removed'), count(later))
    } finally { await s.stop() }
  }

  t.section('Starting without a private JWT_SECRET')
  for (const secret of [undefined, '', 'examlock-dev-secret-change-in-prod']) {
    const env = { ...process.env, PORT: '0', DB_PATH: ':memory:', UPLOADS_PATH: `${srv.dir}/uploads`, JWT_SECRET: secret }
    if (secret === undefined) delete env.JWT_SECRET
    const r = spawnSync(process.execPath, ['server/index.js'], { cwd: ROOT, env, timeout: 5000, encoding: 'utf8' })
    t.check(`server refuses to start (${secret === undefined ? 'unset' : secret ? 'the public dev value' : 'empty'})`, r.status === 1 && r.stderr.includes('JWT_SECRET'), `${r.status} ${r.stderr}`)
  }

  t.section('Question attachments')
  const upload = async (bytes, type, name, tok = T1) => {
    const fd = new FormData()
    fd.append('file', new Blob([bytes], { type }), name)
    const r = await a.raw('/api/upload', { method: 'POST', body: fd }, tok)
    return { status: r.status, body: await r.json().catch(() => null) }
  }
  const img = await upload(Buffer.from('89504e470d0a1a0a', 'hex'), 'image/png', 'evil.html')
  t.check('image upload accepted', img.status === 200 && img.body?.kind === 'image', JSON.stringify(img.body))
  t.check('stored extension follows the type, not the filename', /\.png$/.test(img.body?.url || ''), img.body?.url)
  const pdf = await upload(Buffer.from('%PDF-1.4\n%%EOF'), 'application/pdf', 'reading.pdf')
  t.check('pdf upload accepted as kind pdf', pdf.status === 200 && pdf.body?.kind === 'pdf' && /\.pdf$/.test(pdf.body.url), JSON.stringify(pdf.body))
  t.check('original name returned for display', pdf.body?.name === 'reading.pdf')
  const served = await fetch(srv.base + pdf.body.url)
  t.check('pdf served with a pdf content type', served.status === 200 && (served.headers.get('content-type') || '').includes('application/pdf'), served.headers.get('content-type'))
  const txt = await upload(Buffer.from('hello'), 'text/plain', 'notes.txt')
  t.check('other types rejected with a JSON 400', txt.status === 400 && /PDF/.test(txt.body?.error || ''), JSON.stringify(txt.body))
  t.check('upload requires auth', (await a.raw('/api/upload', { method: 'POST', body: new FormData() })).status === 401)

  t.section('Sittings rotate when an exam with activity is reopened')
  const rot = await createOpenExam(a, T1, { title: 'Rotating' })
  const A = rot.session_id
  const reopenOpen = await a.patch(`/api/exams/${rot.id}/active`, { is_active: true }, T1)
  t.check('opening an already open exam keeps the sitting', reopenOpen.body?.session_id === A)
  await a.patch(`/api/exams/${rot.id}/active`, { is_active: false }, T1)
  t.check('closing stamps ended_at', Boolean((await a.get(`/api/sessions/${A}`, T1)).body?.ended_at))
  const reuse = await a.patch(`/api/exams/${rot.id}/active`, { is_active: true }, T1)
  t.check('reopening an unused sitting reuses it', reuse.body?.session_id === A)
  t.check('reuse clears ended_at', (await a.get(`/api/sessions/${A}`, T1)).body?.ended_at === null)
  await submit(a, { session_id: A, student_name: 'Zed', answers: { q1: 1 }, violations: 0 })
  await a.patch(`/api/exams/${rot.id}/active`, { is_active: false }, T1)
  const rotated = await a.patch(`/api/exams/${rot.id}/active`, { is_active: true }, T1)
  const Bs = rotated.body?.session_id
  t.check('reopening after a submission starts a new sitting', Boolean(Bs) && Bs !== A, `${A} -> ${Bs}`)
  t.check('students joining now land in the new sitting', (await a.get(`/api/exams/code/${rot.code}`)).body?.active_session_id === Bs)
  t.check('old sitting keeps its submission', (await a.get(`/api/sessions/${A}/submissions`, T1)).body?.length === 1)
  t.check('new sitting starts empty', (await a.get(`/api/sessions/${Bs}/submissions`, T1)).body?.length === 0)
  const { body: sittings } = await a.get(`/api/exams/${rot.id}/sessions`, T1)
  t.check('sessions list has both, newest first', sittings?.length === 2 && sittings[0].id === Bs && sittings[1].id === A)
  t.check('sessions list marks the current one and counts submissions', sittings?.[0].is_current === true && sittings[1].is_current === false && sittings[1].submission_count === 1)
  t.check('sessions list is teacher-scoped', (await a.get(`/api/exams/${rot.id}/sessions`, T2)).status === 404)

  t.section('Exam list summary and quick actions')
  const { body: listed } = await a.get('/api/exams', T1)
  const smoke = listed.find(e => e.id === id)
  t.check('list carries a summary per exam', Boolean(smoke?.summary) && typeof smoke.summary.joined === 'number')
  t.check('summary counts the submissions', smoke?.summary.submitted === 2 && smoke.summary.sittings === 1, JSON.stringify(smoke?.summary))
  t.check('list carries is_archived', smoke?.is_archived === 0)

  const dup = await a.post(`/api/exams/${id}/duplicate`, undefined, T1)
  t.check('duplicate returns a new id and code', dup.status === 200 && dup.body?.id && dup.body.id !== id && dup.body.code !== code, JSON.stringify(dup.body))
  const { body: copy } = await a.get(`/api/exams/${dup.body.id}`, T1)
  t.check('copy is closed, titled as a copy, same questions', copy?.is_active === 0 && copy.title === 'Smoke Exam (copy)' && copy.questions.length === 2)
  t.check('copy has fresh question ids', copy?.questions.every(q => !['q1', 'q2'].includes(q.id)))
  t.check('duplicate is teacher-scoped', (await a.post(`/api/exams/${id}/duplicate`, undefined, T2)).status === 404)

  const recoded = await a.post(`/api/exams/${id}/code`, undefined, T1)
  t.check('new code issued', recoded.status === 200 && /^[A-Z0-9]{6}$/.test(recoded.body?.code || '') && recoded.body.code !== code, JSON.stringify(recoded.body))
  t.check('exam carries the new code', (await a.get(`/api/exams/${id}`, T1)).body?.code === recoded.body.code)
  t.check('old code no longer joins', (await a.get(`/api/exams/code/${code}`)).status === 404)
  t.check('new code joins', (await a.get(`/api/exams/code/${recoded.body.code}`)).status === 200)
  t.check('recode is teacher-scoped', (await a.post(`/api/exams/${id}/code`, undefined, T2)).status === 404)

  const arch = await a.patch(`/api/exams/${id}/archive`, { is_archived: true }, T1)
  const archived = (await a.get(`/api/exams/${id}`, T1)).body
  t.check('archiving an open exam closes it', arch.status === 200 && archived?.is_archived === 1 && archived.is_active === 0)
  t.check('archived sitting got an end stamp', Boolean((await a.get(`/api/sessions/${SID}`, T1)).body?.ended_at))
  t.check('archived exam cannot be opened', (await a.patch(`/api/exams/${id}/active`, { is_active: true }, T1)).status === 400)
  await a.patch(`/api/exams/${id}/archive`, { is_archived: false }, T1)
  t.check('unarchived exam opens again', (await a.patch(`/api/exams/${id}/active`, { is_active: true }, T1)).status === 200)
  t.check('archive is teacher-scoped', (await a.patch(`/api/exams/${id}/archive`, { is_archived: true }, T2)).status === 404)

  t.section('Suspension takes effect immediately')
  const ADMIN_TOKEN = await loginAdmin(a)
  const { body: teachers } = await a.get('/api/admin/teachers', ADMIN_TOKEN)
  const t2 = teachers.find(x => x.email === 't2@x.com')
  t.check('T2 works before suspension', (await a.get('/api/exams', T2)).status === 200)
  await a.patch(`/api/admin/teachers/${t2.id}/suspend`, { is_suspended: true }, ADMIN_TOKEN)
  const suspended = await a.get('/api/exams', T2)
  t.check('suspended teacher gets 403 with existing token', suspended.status === 403, String(suspended.status))
  t.check('suspended teacher fails /me, so the client logs out', (await a.get('/api/auth/me', T2)).status === 403)
  t.check('suspended teacher cannot log in', (await a.post('/api/auth/login', { email: 't2@x.com', password: PASSWORD })).status === 403)
  await a.patch(`/api/admin/teachers/${t2.id}/suspend`, { is_suspended: false }, ADMIN_TOKEN)
  t.check('unsuspend restores access', (await a.get('/api/exams', T2)).status === 200)
  await a.del(`/api/admin/teachers/${t2.id}`, ADMIN_TOKEN)
  t.check('deleted teacher token gets 401', (await a.get('/api/exams', T2)).status === 401)
  t.check('owner unaffected', (await a.get('/api/exams', T1)).status === 200)
} finally {
  await srv.stop()
}
process.exit(t.done('http') ? 1 : 0)
