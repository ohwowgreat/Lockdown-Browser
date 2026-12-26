// Grading: the scoring rules, the server's grade route and the CSV, then a
// teacher setting points and grading a class in a real browser.
import { startServer, checker, api, registerTeacher, createOpenExam, joinAs, submit, sql, loadPlaywright, ensureBuild, MC, SHORT } from './lib.mjs'
import { parsePoints, questionPoints, gradeAnswer, scoreSubmission } from '../shared/grading.js'

const t = checker()
const same = (x, y) => JSON.stringify(x) === JSON.stringify(y)

t.section('Scoring rules')
{
  const read = { 5: 5, '2.5': 2.5, '2,5': 2.5, '.5': 0.5, ' 3 ': 3, 0: 0, 8.29: 8.29 }
  t.check('points are read with a point or a comma', Object.entries(read).every(([k, v]) => parsePoints(k, 10) === v))
  t.check('anything else is refused', ['', null, undefined, '-1', '11', '1e1', 'five', '1.234', 'NaN', '1/2', '.'].every(v => parsePoints(v, 10) === null))
  t.check('a question without points is worth 1', questionPoints({}) === 1 && questionPoints({ points: 0 }) === 0 && questionPoints({ points: 'x' }) === 1)
  const mc = { ...MC('m', '', ['a', 'b'], 1), points: 3 }, essay = { id: 'e', type: 'essay', points: 5 }
  t.check('multiple choice scores itself', gradeAnswer(mc, 1).points === 3 && gradeAnswer(mc, 0).points === 0 && gradeAnswer(mc).points === 0)
  t.check('no answer is never right, even without a key', gradeAnswer({ ...mc, correct: undefined }).points === 0)
  t.check('a written answer waits for the teacher', gradeAnswer(essay, 'text').points === null)
  t.check('an empty one counts as 0', gradeAnswer(essay, ' \n').points === 0 && gradeAnswer(essay).points === 0)
  t.check('the teacher\'s points count, also for an empty answer', gradeAnswer(essay, 'text', { points: 4, max: 5 }).points === 4 && gradeAnswer(essay, '', { points: 1, max: 5 }).points === 1)
  t.check('changed worth asks for a new grade', gradeAnswer({ ...essay, points: 10 }, 'text', { points: 4, max: 5 }).points === null)
  t.check('but 0 stays 0', gradeAnswer({ ...essay, points: 10 }, 'text', { points: 0, max: 5 }).points === 0)
  t.check('totals have no rounding noise', scoreSubmission([1, 2, 3].map(id => ({ id, type: 'essay' })), { answers: { 1: 'a', 2: 'a', 3: 'a' }, grades: { 1: { points: 0.1, max: 1 }, 2: { points: 0.2, max: 1 }, 3: { points: 0.4, max: 1 } } }).points === 0.7)
}

const srv = await startServer({ admin: true })
const a = api(srv.base)
let browser
try {
  const T1 = await registerTeacher(a, 'g1@x.com')
  const T2 = await registerTeacher(a, 'g2@x.com')
  const questions = [
    { ...MC('m', 'Pick', ['no', 'yes'], 1), points: 2 },
    { ...SHORT('s', 'Say "why"'), points: 5 },
    { id: 'd', type: 'drawing', text: 'Draw' },
  ]
  const { id, session_id: S } = await createOpenExam(a, T1, { title: 'Graded', questions })
  const subs = async () => (await a.get(`/api/sessions/${S}/submissions`, T1)).body
  const grade = (sub, body, tok = T1, session = S) => a.put(`/api/sessions/${session}/submissions/${sub}/grade`, { from_draft: 0, ...body }, tok)
  const csvRows = async () => (await a.get(`/api/sessions/${S}/export.csv`, T1)).text.split('\n').map(l => (l.match(/"(?:[^"]|"")*"/g) || []).map(c => c.slice(1, -1)))

  t.section('Saving points')
  const ann = (await submit(a, { session_id: S, student_name: 'Ann', answers: { m: 1, s: 'because', d: 'data:image/png;base64,AAAA' } })).body.id
  t.check('a new submission has no points yet', same((await subs())[0].grades, {}))
  t.check('points are saved', (await grade(ann, { question_id: 's', points: 4.5 })).status === 200 && same((await subs())[0].grades, { s: { points: 4.5, max: 5 } }), JSON.stringify((await subs())[0].grades))
  t.check('too many, negative or odd points are refused', (await Promise.all([6, -1, 'x', 1.234, undefined, [], {}].map(points => grade(ann, { question_id: 's', points })))).every(r => r.status === 400))
  t.check('and change nothing', same((await subs())[0].grades, { s: { points: 4.5, max: 5 } }))
  t.check('multiple choice cannot be graded by hand', (await grade(ann, { question_id: 'm', points: 2 })).status === 400)
  t.check('nor an unknown question', (await grade(ann, { question_id: '__proto__', points: 1 })).status === 400)
  t.check('another teacher gets 404', (await grade(ann, { question_id: 's', points: 1 }, T2)).status === 404)
  const other = await createOpenExam(a, T2, { questions })
  t.check('also by way of their own exam', (await grade(ann, { question_id: 's', points: 1 }, T2, other.session_id)).status === 404)
  t.check('no token gets 401', (await a.put(`/api/sessions/${S}/submissions/${ann}/grade`, { question_id: 's', points: 1 })).status === 401)

  t.section('CSV')
  {
    let [head, row] = await csvRows()
    const at = name => row[head.indexOf(name)]
    t.check('no total while something is ungraded', at('Total Points') === '' && at('Points Possible') === '8' && at('Still To Grade') === '1', row.join('|'))
    t.check('points for each question', at('Q1 Points (of 2)') === '2' && at('Q2 Points (of 5)') === '4.5' && at('Q3 Points (of 1)') === '', head.join('|'))
    t.check('quotes in a question are written once', head.includes('Q2: Say ""why""'), head.join('|'))
    await grade(ann, { question_id: 'd', points: 1 })
    ;[head, row] = await csvRows()
    t.check('the total once all is graded', at('Total Points') === '7.5' && at('Still To Grade') === '0', row.join('|'))
    await grade(ann, { question_id: 'd', points: null })
    ;[head, row] = await csvRows()
    t.check('points can be taken back', at('Still To Grade') === '1')
  }

  t.section('A handed-in submission the student then replaces')
  {
    const key = await joinAs(a, S, 'Ben')
    await a.put(`/api/sessions/${S}/draft`, { student_name: 'Ben', student_key: key, answers: { s: 'half', d: 'data:same' } })
    await a.post(`/api/sessions/${S}/students/hand-in`, { student_name: 'Ben' }, T1)
    const ben = async () => (await subs()).find(s => s.student_name === 'Ben')
    const { id: benId } = await ben()
    await grade(benId, { question_id: 's', points: 2, from_draft: 1 })
    await grade(benId, { question_id: 'd', points: 1, from_draft: 1 })
    await submit(a, { session_id: S, student_name: 'Ben', student_key: key, answers: { s: 'whole', d: 'data:same' } })
    t.check('points stay only where the answer is the same', same((await ben()).grades, { d: { points: 1, max: 1 } }), JSON.stringify((await ben()).grades))
    t.check('points meant for the old answers are refused', (await grade(benId, { question_id: 's', points: 2, from_draft: 1 })).status === 409)
  }
  sql(srv, "DELETE FROM submissions WHERE student_name = 'Ben'")
  sql(srv, 'UPDATE submissions SET grades = NULL')

  const pw = loadPlaywright()
  if (!pw) console.log('SKIP  browser part: Playwright not found.')
  else {
    ensureBuild()
    browser = await pw.chromium.launch(process.env.CHROMIUM_PATH ? { executablePath: process.env.CHROMIUM_PATH } : {})
    const ctx = await browser.newContext({ viewport: { width: 1300, height: 900 } })
    const errors = [], dialogs = []
    const open = async () => {
      const p = await ctx.newPage()
      p.on('pageerror', e => errors.push(e.message))
      p.on('dialog', d => { dialogs.push(d.message()); d.accept() })
      return p
    }
    const page = await open()
    const until = async (fn, ms = 5000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await page.waitForTimeout(50) } return false }
    const shows = (loc, ms = 5000) => loc.first().waitFor({ state: 'visible', timeout: ms }).then(() => true, () => false)
    await page.goto(srv.base)
    await page.evaluate(tok => localStorage.setItem('token', tok), T1)
    await submit(a, { session_id: S, student_name: 'Cid', answers: { m: 0, s: 'dunno' } })
    const grades = async name => (await subs()).find(s => s.student_name === name).grades

    t.section('Grading in the browser')
    await page.goto(`${srv.base}/teacher/exam/${id}?tab=submissions`)
    const row = (name, p = page) => p.locator('tbody tr', { hasText: name })
    t.check('the list shows what is left', await shows(row('Ann').getByText('2 to grade')) && await shows(row('Cid').getByText('1 to grade')))
    t.check('and the tile counts students', await shows(page.locator('[class*="tile"]', { hasText: 'Still to grade' }).getByText('2', { exact: true })))
    await row('Ann').getByRole('button', { name: 'Grade' }).click()
    const box = (n, p = page) => p.getByLabel(`Points for question ${n}`)
    await box(2).fill('4,5')
    await box(2).press('Enter')
    t.check('Enter saves and moves to the next answer', await until(async () => same((await grades('Ann')).s, { points: 4.5, max: 5 })) && await box(3).evaluate(el => el === document.activeElement))
    await box(3).fill('9')
    await page.keyboard.press('Enter')
    t.check('too many points are refused on the spot', await shows(page.getByText('Not saved. Enter 0 to 1')) && !(await grades('Ann')).d)
    await page.getByRole('button', { name: 'Full' }).nth(1).click()
    t.check('Full gives all points', await until(async () => (await grades('Ann')).d?.points === 1))
    t.check('the total appears', await shows(row('Ann').getByText('7.5/8')))
    t.check('the average counts finished results only', await shows(page.getByText('Average score (1 graded)')))

    const second = await open()
    await second.goto(`${srv.base}/teacher/exam/${id}?tab=submissions`)
    await shows(row('Cid', second))
    await page.getByRole('button', { name: 'Next student to grade' }).click()
    t.check('Next opens the student who is left', await shows(page.getByText('dunno').last()) && await box(2).evaluate(el => el === document.activeElement))
    t.check('a missing drawing already counts as 0', await shows(page.getByText('No answer, counts as 0')))
    await box(2).fill('3')
    await row('Cid').getByRole('button', { name: 'Close' }).click()
    t.check('closing the submission saves what was typed', await until(async () => (await grades('Cid')).s?.points === 3))
    t.check('another open window follows along', await shows(row('Cid', second).getByText('3/8')))
    t.check('nothing is left to grade', await until(async () => (await page.getByText('Still to grade').count()) === 0))

    await row('Cid').getByRole('button', { name: 'Open' }).click()
    await page.route('**/grade', r => r.abort())
    await box(2).fill('5'); await box(2).press('Tab')
    t.check('a lost connection is reported', await shows(page.getByText('Not saved: no connection to the server')) && (await box(2).inputValue()) === '5')
    await page.unroute('**/grade')
    await box(2).focus(); await box(2).press('Enter')
    t.check('and the same points can be sent again', await until(async () => (await grades('Cid')).s?.points === 5))
    await box(2).fill('2')
    await page.getByRole('tab', { name: 'Settings' }).click()
    t.check('leaving the page saves too', await until(async () => (await grades('Cid')).s?.points === 2))

    t.section('Grading on a phone')
    {
      const phone = await open()
      await phone.setViewportSize({ width: 390, height: 800 })
      await phone.goto(`${srv.base}/teacher/exam/${id}?tab=submissions`)
      await row('Ann', phone).getByRole('button', { name: 'Open' }).click()
      await box(2, phone).waitFor()
      const inside = async loc => { const b = await loc.boundingBox(); return b.x >= 0 && b.x + b.width <= 390 }
      t.check('the points box and buttons are on screen', await inside(box(2, phone)) && await inside(phone.getByRole('button', { name: 'Zero' }).first()) && await inside(row('Ann', phone).getByRole('button', { name: 'Close' })))
      t.check('the page does not slide sideways', await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), String(await phone.evaluate(() => document.documentElement.scrollWidth)))
    }

    t.section('Points in the exam builder')
    await page.goto(`${srv.base}/teacher/exam/${id}/edit`)
    t.check('points are loaded, 1 where none were set', await until(async () => (await box(2).inputValue().catch(() => '')) === '5') && (await box(3).inputValue()) === '1')
    t.check('with the total', await shows(page.getByText('Total: 8 points')))
    await box(2).fill('lots')
    await page.getByRole('button', { name: 'Save Exam' }).click()
    t.check('saving needs real points', await until(() => dialogs.some(d => d.startsWith('Enter the points for question 2'))))
    await box(2).fill('10')
    await page.getByRole('button', { name: 'Save Exam' }).click()
    await page.waitForURL(u => !u.pathname.endsWith('/edit'))
    t.check('points are stored as numbers', same((await a.get(`/api/exams/${id}`, T1)).body.questions.map(q => q.points), [2, 10, 1]))
    await page.goto(`${srv.base}/teacher/exam/${id}?tab=submissions`)
    await row('Cid').getByRole('button', { name: 'Grade' }).click()
    t.check('grades from before the change are asked for again', await shows(page.getByText('You gave 2 of 5 before this question was changed to 10')))
    t.check('no page errors', errors.length === 0, errors.join('; '))
  }
} finally {
  await browser?.close()
  await srv.stop()
}
process.exit(t.done('grading.e2e') ? 1 : 0)
