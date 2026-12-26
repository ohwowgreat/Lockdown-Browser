// Browser checks that nobody's work is silently lost: two students with one
// name, drawings across a reload, refused submissions, and the exam builder's
// answer key and failed saves. Skips cleanly when Playwright is not available.
import { startServer, checker, api, registerTeacher, createOpenExam, sql, loadPlaywright, ensureBuild, MC, SHORT } from './lib.mjs'

const pw = loadPlaywright()
if (!pw) {
  console.log('SKIP  browser tests: Playwright not found (see README).')
  process.exit(0)
}
ensureBuild()

const srv = await startServer()
const a = api(srv.base)
const t = checker()
const B = srv.base
const visible = (loc, ms = 8000) => loc.waitFor({ state: 'visible', timeout: ms }).then(() => true, () => false)

const browser = await pw.chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {})
// Each student gets a context of their own, like a separate machine.
async function newStudent() {
  const page = await (await browser.newContext()).newPage()
  page.on('dialog', d => d.accept())
  return page
}
async function tryJoin(page, code, name) {
  await page.goto(`${B}/student?code=${code}`)
  await page.getByPlaceholder('First and Last Name').fill(name)
  await page.getByRole('button', { name: /Join Exam/ }).click()
}
async function join(page, code, name) {
  await tryJoin(page, code, name)
  await page.waitForURL(/\/student\/exam/, { timeout: 10000 })
}
const submissionsOf = async (sid, token) => (await a.get(`/api/sessions/${sid}/submissions`, token)).body

try {
  const token = await registerTeacher(a, 'safety@x.com')

  t.section('Two students with the same name')
  {
    const exam = await createOpenExam(a, token, { questions: [SHORT('q', 'Why?')] })
    const first = await newStudent(), second = await newStudent()
    await join(first, exam.code, 'Alex')
    await tryJoin(second, exam.code, ' Alex ')
    t.check('second Alex is told at the door', await visible(second.getByText(/already in this exam/)))
    t.check('second Alex did not enter', second.url().includes('/student?'))
    await tryJoin(second, exam.code, 'Alex B')
    await second.waitForURL(/\/student\/exam/, { timeout: 10000 })
    await join(first, exam.code, 'Alex')
    t.check('first Alex can leave and rejoin from the same browser', first.url().includes('/student/exam'))
    await first.getByPlaceholder('Your answer...').fill('from the first')
    await second.getByPlaceholder('Your answer...').fill('from the second')
    for (const p of [first, second]) {
      await p.getByRole('button', { name: /Submit Exam/ }).click()
      await p.waitForURL(/\/student\/done/, { timeout: 10000 })
    }
    const answers = Object.fromEntries((await submissionsOf(exam.session_id, token)).map(s => [s.student_name, s.answers.q]))
    t.check('both sets of answers are stored', answers.Alex === 'from the first' && answers['Alex B'] === 'from the second', JSON.stringify(answers))
    await tryJoin(first, exam.code, 'Alex')
    t.check('rejoining after submitting is refused', await visible(first.getByText(/already submitted/)))
  }

  t.section('A refused submission is shown, not retried forever')
  {
    const exam = await createOpenExam(a, token, { questions: [SHORT('q', 'Why?')] })
    const p = await newStudent()
    await join(p, exam.code, 'Rae')
    await p.getByPlaceholder('Your answer...').fill('keep me')
    let posts = 0
    await p.route('**/api/submissions', r => { posts++; return r.fulfill({ status: 413, body: 'too large' }) })
    await p.getByRole('button', { name: /Submit Exam/ }).click()
    t.check('student is told it was not submitted', await visible(p.getByText(/Your exam was not submitted/)))
    await p.waitForTimeout(2500)
    t.check('it was not retried on its own', posts === 1, String(posts))
    t.check('the answer is still there', (await p.getByPlaceholder('Your answer...').inputValue()) === 'keep me')
    await p.unroute('**/api/submissions')
    await p.getByRole('button', { name: /Submit Exam/ }).click()
    await p.waitForURL(/\/student\/done/, { timeout: 10000 })
    t.check('submitting again works', (await submissionsOf(exam.session_id, token))[0]?.answers.q === 'keep me')
  }

  t.section('A reload does not reset the exam')
  {
    const exam = await createOpenExam(a, token, { questions: [SHORT('q', 'Why?')], time_limit: 10, settings: { navigation: 'track', copy_paste: 'off', log_keystrokes: true } })
    const p = await newStudent()
    await join(p, exam.code, 'Vic')
    t.check('student is told keystrokes are logged', await visible(p.getByText(/Keystroke logging is on/)))
    await p.waitForTimeout(800)   // entering fullscreen would count as coming back
    await p.evaluate(() => window.dispatchEvent(new Event('blur')))
    t.check('violation shown', await visible(p.getByText(/1 violation$/)))
    await p.reload()
    t.check('violation still shown after a reload', await visible(p.getByText(/1 violation$/)))

    const dash = await (await browser.newContext()).newPage()
    await dash.addInitScript(tok => localStorage.setItem('token', tok), token)
    await dash.goto(`${B}/teacher/exam/${exam.id}?tab=live`)
    await dash.getByRole('button', { name: 'Pause' }).click()
    const overlay = p.getByText(/paused by your teacher/)
    await visible(overlay)
    await p.reload()
    await p.getByText('Why?').waitFor({ state: 'attached' })
    t.check('still paused as soon as the page is back', await overlay.isVisible())
    await p.waitForTimeout(800)
    t.check('and after the server has answered', await overlay.isVisible())
    // Resumed while the student's page was closed.
    await p.goto('about:blank')
    await dash.getByRole('button', { name: 'Resume' }).click()
    await dash.getByRole('button', { name: 'Pause' }).waitFor()
    await p.goBack()
    t.check('a resume missed while away is picked up', await visible(p.getByText('Why?')) && await overlay.waitFor({ state: 'hidden', timeout: 5000 }).then(() => true, () => false))

    await p.getByPlaceholder('Your answer...').fill('written in time')
    await p.waitForTimeout(200)
    sql(srv, 'UPDATE session_students SET deadline_at = ? WHERE session_id = ?', Date.now() - 5.5 * 60_000, exam.session_id)
    await p.evaluate(() => sessionStorage.setItem('deadline', String(Date.now() - 1000)))
    await p.reload()
    await p.waitForURL(/\/student\/done/, { timeout: 10000 })
    const [sub] = await submissionsOf(exam.session_id, token)
    t.check('time running out while away submits the saved answers', sub?.answers.q === 'written in time', JSON.stringify(sub))
    t.check('with the violation and the late mark', sub?.violations === 1 && sub.late === '5 min over time', JSON.stringify(sub))
    await dash.getByRole('tab', { name: /^Submissions/ }).click()
    t.check('the teacher sees the late badge', await visible(dash.getByText('Late: 5 min over time')))
  }

  t.section('A dead or wiped device')
  {
    const exam = await createOpenExam(a, token, { questions: [SHORT('q', 'Why?'), { id: 'd', type: 'drawing', text: 'Draw' }], time_limit: 20 })
    const dash = await (await browser.newContext()).newPage()
    dash.on('dialog', d => d.accept())
    await dash.addInitScript(tok => localStorage.setItem('token', tok), token)
    await dash.goto(`${B}/teacher/exam/${exam.id}?tab=live`)
    const row = name => dash.locator('[class*="studentRow"]', { hasText: name })

    const old = await newStudent(), gone = await newStudent()
    await join(old, exam.code, 'Kim')
    await join(gone, exam.code, 'Gus')
    // The server is unreachable at first; saving must catch up on its own.
    await old.route('**/draft', r => r.abort())
    await old.getByPlaceholder('Your answer...').fill('typed on the old one')
    t.check('student is told when saving fails', await visible(old.getByText(/Not saved online yet/)))
    await old.unroute('**/draft')
    t.check('and when it has caught up', await visible(old.getByText('✓ Saved')))
    await gone.getByPlaceholder('Your answer...').fill('Gus was here')
    await visible(gone.getByText('✓ Saved'))
    t.check('the teacher sees that answers are saved', await visible(row('Kim').getByText(/answers saved/)))
    t.check('no recovery buttons while connected', (await row('Kim').getByRole('button', { name: 'Allow new device' }).count()) === 0)

    await gone.context().close()
    await old.goto('about:blank')
    t.check('the teacher sees the disconnect', await visible(row('Kim').getByText('Disconnected')) && await visible(row('Gus').getByText('Disconnected')))

    const fresh = await newStudent()
    await tryJoin(fresh, exam.code, 'Kim')
    t.check('a new device is told to ask the teacher', await visible(fresh.getByText(/ask your teacher to let you back in/)))
    await row('Kim').getByRole('button', { name: 'Allow new device' }).click()
    t.check('the release shows', await visible(row('Kim').getByText('May rejoin from any device')))
    await join(fresh, exam.code, 'Kim')
    t.check('the answers are on the new device', await fresh.waitForFunction(() => document.querySelector('[data-answer-question-id]')?.value === 'typed on the old one', null, { timeout: 5000 }).then(() => true, () => false))
    t.check('the row is back to in progress', await visible(row('Kim').getByText('In Progress')))

    // The old device comes back to life with the exam still open.
    await old.goBack()
    await old.getByPlaceholder('Your answer...').fill('typing on the wrong one')
    t.check('the old device says it no longer saves', await visible(old.getByText(/continued on another device/)))
    await fresh.getByPlaceholder('Your answer...').fill('finished on the new one')
    await fresh.getByRole('button', { name: /Submit Exam/ }).click()
    await fresh.waitForURL(/\/student\/done/, { timeout: 10000 })

    await row('Gus').getByRole('button', { name: 'Hand in saved answers' }).click()
    t.check('handed-in answers show as submitted', await visible(row('Gus').getByText('Submitted')))
    await dash.getByRole('tab', { name: /^Submissions/ }).click()
    t.check('and are labelled', await visible(dash.getByText('Handed in by teacher')))
    const answers = Object.fromEntries((await submissionsOf(exam.session_id, token)).map(s => [s.student_name, s.answers.q]))
    t.check('both students\' work is in', answers.Kim === 'finished on the new one' && answers.Gus === 'Gus was here', JSON.stringify(answers))
  }

  t.section('Drawings survive a reload')
  {
    const exam = await createOpenExam(a, token, { questions: [{ id: 'd', type: 'drawing', text: 'Draw' }] })
    const p = await newStudent()
    await join(p, exam.code, 'Dee')
    // Going fullscreen shifts the page a moment after it appears.
    const settled = async () => { await p.locator('#react-sketch-canvas').waitFor(); await p.waitForTimeout(600) }
    await settled()
    const saved = () => p.evaluate(() => JSON.parse(localStorage[Object.keys(localStorage).find(k => k.startsWith('ld_answers'))] || '{}').d)
    // Draws a horizontal line and waits for the saved picture to change.
    const line = async y => {
      const before = await saved()
      const box = await p.locator('#react-sketch-canvas').boundingBox()
      await p.mouse.move(box.x + 20, box.y + y)
      await p.mouse.down()
      await p.mouse.move(box.x + 300, box.y + y, { steps: 5 })
      await p.mouse.up()
      for (let i = 0; i < 50 && (await saved()) === before; i++) await p.waitForTimeout(50)
    }
    // Which of the given heights have ink at x=150 in the saved picture.
    const inkAt = async ys => p.evaluate(async ({ url, ys }) => {
      const img = new Image()
      img.src = url
      await img.decode()
      const c = document.createElement('canvas')
      c.width = img.width; c.height = img.height
      const g = c.getContext('2d')
      g.drawImage(img, 0, 0)
      return ys.filter(y => {
        const px = g.getImageData(150, y - 3, 1, 7).data
        for (let i = 0; i < px.length; i += 4) if (px[i + 3] > 200 && px[i] < 80) return true
        return false
      }).join()
    }, { url: await saved(), ys })
    const reload = async () => { await p.reload(); await settled() }

    await line(50)
    await line(100)
    t.check('two lines saved', (await inkAt([50, 100, 150, 200])) === '50,100')
    const beforeReload = await saved()
    await reload()
    t.check('the saved drawing is back on the canvas', (await p.locator('#react-sketch-canvas image').getAttribute('xlink:href', { timeout: 3000 }).catch(() => '')) === beforeReload)
    await line(150)
    t.check('drawing more keeps the earlier lines', (await inkAt([50, 100, 150, 200])) === '50,100,150', await inkAt([50, 100, 150, 200]))
    await reload()
    await line(200)
    t.check('and again after a second reload', (await inkAt([50, 100, 150, 200])) === '50,100,150,200', await inkAt([50, 100, 150, 200]))
    await p.getByRole('button', { name: 'Clear' }).click()
    await p.waitForTimeout(200)
    await line(100)
    t.check('Clear removes the restored drawing too', (await inkAt([50, 100, 150, 200])) === '100', await inkAt([50, 100, 150, 200]))
  }

  t.section('Exam builder: answer key and failed saves')
  {
    const { body: exam } = await a.post('/api/exams', { title: 'Key', questions: [MC('q', 'Pick C', ['A', 'B', 'C', 'D'], 2)] }, token)
    const ctx = await browser.newContext()
    await ctx.addInitScript(tok => localStorage.setItem('token', tok), token)
    const p = await ctx.newPage()
    const dialogs = []
    p.on('dialog', d => { dialogs.push(d.message()); d.accept() })
    const edit = async () => { await p.goto(`${B}/teacher/exam/${exam.id}/edit`); await p.getByPlaceholder('Option 1').waitFor() }
    const options = () => p.locator('input[placeholder^="Option "]')
    const remove = async text => {
      const values = await options().evaluateAll(els => els.map(e => e.value))
      await options().nth(values.indexOf(text)).locator('xpath=following-sibling::button').click()
    }
    const marked = () => p.evaluate(() => document.querySelector('input[type=radio]:checked')?.nextElementSibling.value ?? null)
    const stored = async () => (await a.get(`/api/exams/${exam.id}`, token)).body
    const save = p.getByRole('button', { name: 'Save Exam' })

    await edit()
    await p.waitForFunction(() => document.querySelector('input[type=radio]:checked'))
    await remove('A')
    t.check('removing an earlier option keeps C correct', (await marked()) === 'C', await marked())
    await remove('D')
    t.check('removing a later option keeps C correct', (await marked()) === 'C', await marked())

    await p.route('**/api/exams/*', r => (r.request().method() === 'PUT' ? r.fulfill({ status: 500, body: '{}' }) : r.continue()))
    await save.click()
    t.check('a failed save is reported', await visible(p.getByText(/Not saved/)))
    t.check('the teacher stays on the page with the edits', p.url().endsWith('/edit') && (await options().count()) === 2)
    await p.unroute('**/api/exams/*')
    await save.click()
    await p.waitForURL(u => !u.pathname.endsWith('/edit'), { timeout: 10000 })
    const q = (await stored()).questions[0]
    t.check('the next save stores the right key', q.options.join() === 'B,C' && q.options[q.correct] === 'C', JSON.stringify(q))

    await edit()
    await p.waitForFunction(() => document.querySelector('input[type=radio]:checked'))
    await p.getByRole('button', { name: '+ Add Option' }).click()
    await remove('C')
    t.check('removing the correct option leaves none marked', (await marked()) === null, await marked())
    await save.click()
    t.check('saving asks for a correct answer', dialogs.some(m => /correct answer for question 1/.test(m)), dialogs.join())
    t.check('nothing was saved without one', (await stored()).questions[0].options.join() === 'B,C')

    await p.route('**/api/exams/*', r => (r.request().method() === 'GET' ? r.fulfill({ status: 500, body: '{}' }) : r.continue()))
    await p.reload()
    t.check('an exam that fails to load cannot be overwritten', await visible(p.getByText(/could not be loaded/)) && await save.isDisabled())
  }

  t.section('The last keystrokes before submitting')
  {
    // Whether they were lost came down to timing, so several students try.
    const ex = await createOpenExam(a, token, { questions: [SHORT('q', 'Why?')], settings: { navigation: 'off', copy_paste: 'off', log_keystrokes: true } })
    const names = ['K1', 'K2', 'K3', 'K4', 'K5', 'K6']
    await Promise.all(names.map(async name => {
      const p = await newStudent()
      await join(p, ex.code, name)
      await p.getByPlaceholder('Your answer...').pressSequentially('zq')
      await p.getByRole('button', { name: /Submit Exam/ }).click()
      await p.waitForURL(/\/student\/done/, { timeout: 10000 })
    }))
    const count = (type, extra = '') => sql(srv, `SELECT COUNT(DISTINCT student_name) AS n FROM events WHERE session_id = ? AND type = ? ${extra}`, ex.session_id, type)[0].n
    for (let i = 0; i < 50 && count('disconnected') < names.length; i++) await new Promise(r => setTimeout(r, 100))
    t.check('every student is seen leaving, once', count('disconnected') === names.length && sql(srv, "SELECT COUNT(*) AS n FROM events WHERE session_id = ? AND type = 'joined'", ex.session_id)[0].n === names.length)
    t.check('and their last keystrokes are kept', count('keystrokes', "AND detail LIKE '%z, q%'") === names.length, `${count('keystrokes')} of ${names.length}`)
  }
} finally {
  await browser.close()
  await srv.stop()
}
process.exit(t.done('safety') ? 1 : 0)
