// Backups: nightly copies, the space limit, the full download, and restoring.
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import Database from 'better-sqlite3'
import { startServer, checker, api, registerTeacher, loginAdmin, createOpenExam, submit, sql, sleep } from './lib.mjs'
import { isDue, planCopies } from '../server/backup.js'

const t = checker()
const at = s => Date.parse(s)
const MB = 1024 * 1024
const copiesOf = (...sizes) => sizes.map((s, i) => ({ name: `c${i}`, size: s * MB }))
const names = plan => plan && plan.map(c => c.name).join()

// Reads a zip through its central directory: { name: contents }.
function unzip(buf) {
  const files = {}
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]))
  let p = buf.readUInt32LE(end + 16)
  for (let n = buf.readUInt16LE(end + 10); n > 0; n--) {
    const [method, size, nameLen, extra, comment, local] =
      [buf.readUInt16LE(p + 10), buf.readUInt32LE(p + 20), buf.readUInt16LE(p + 28), buf.readUInt16LE(p + 30), buf.readUInt16LE(p + 32), buf.readUInt32LE(p + 42)]
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28)
    const data = buf.subarray(start, start + size)
    files[buf.toString('utf8', p + 46, p + 46 + nameLen)] = method ? zlib.inflateRawSync(data) : data
    p += 46 + nameLen + extra + comment
  }
  return files
}

t.section('When a copy is due, and how many are kept')
t.check('due when there is none', isDue(undefined, at('2026-03-05T12:00Z')))
t.check('not due again the same night', !isDue(at('2026-03-05T10:01Z'), at('2026-03-06T09:59Z')))
t.check('due the next night', isDue(at('2026-03-05T10:01Z'), at('2026-03-06T10:00Z')))
t.check('due after nights when the server was down', isDue(at('2026-03-01T10:01Z'), at('2026-03-06T02:00Z')))
const roomy = { total: 5000 * MB, free: 4000 * MB }
t.check('the seventh copy deletes nothing', names(planCopies(copiesOf(1, 1, 1, 1, 1, 1), MB, roomy)) === '')
t.check('the eighth deletes the oldest', names(planCopies(copiesOf(1, 1, 1, 1, 1, 1, 1), MB, roomy)) === 'c6')
t.check('large copies: only what fits in a quarter of the disk', names(planCopies(copiesOf(40, 40, 40), 40 * MB, { total: 500 * MB, free: 300 * MB })) === 'c2')
t.check('nearly full disk: no copy, and none deleted', planCopies(copiesOf(10), 10 * MB, { total: 500 * MB, free: 55 * MB }) === null)

let srv = await startServer({ admin: true })
const { dir } = srv
try {
  let a = api(srv.base)
  const T = await registerTeacher(a, 't@x.com')
  let ADMIN = await loginAdmin(a)
  const nightlyList = async () => (await a.get('/api/admin/backups', ADMIN)).body
  const waitForCopies = async n => {
    for (let i = 0; i < 50 && (await nightlyList()).copies.length < n; i++) await sleep(100)
    return nightlyList()
  }

  t.section('Nightly copies')
  let list = await waitForCopies(1)
  t.check('a new server makes its first copy at once', list.copies.length === 1 && list.error === null, JSON.stringify(list))
  t.check('nothing unfinished is left behind', fs.readdirSync(path.join(dir, 'backups')).length === 1)

  t.section('Full download')
  const exam = await createOpenExam(a, T, { title: 'Before the loss' })
  await submit(a, { session_id: exam.session_id, student_name: 'Ana', answers: { q1: 1 }, violations: 0 })
  const image = Buffer.from('fake png bytes')
  const form = new FormData()
  form.append('file', new Blob([image], { type: 'image/png' }), 'x.png')
  const uploaded = await (await a.raw('/api/upload', { method: 'POST', body: form }, T)).json()
  const upload = path.basename(uploaded.url || '')
  const res = await a.raw('/api/admin/backup', {}, ADMIN)
  const files = unzip(Buffer.from(await res.arrayBuffer()))
  t.check('is a named zip that is not cached', /filename="examlock-backup-.*\.zip"/.test(res.headers.get('content-disposition')) && res.headers.get('cache-control') === 'no-store')
  t.check('holds the uploaded file unchanged', Boolean(upload) && files[`uploads/${upload}`]?.equals(image), Object.keys(files).join())
  t.check('explains where to put the file', files['HOW-TO-RESTORE.txt']?.toString().includes(path.join(dir, 'restore.db')))
  const taken = path.join(dir, 'taken.db')
  fs.writeFileSync(taken, files['examlock.db'])
  const copy = new Database(taken, { readonly: true })
  t.check('holds the newest submission', copy.prepare('SELECT COUNT(*) AS n FROM submissions').get().n === 1)
  copy.close()

  t.section('Only the admin')
  for (const p of ['/api/admin/backup', '/api/admin/backups', `/api/admin/backups/${list.copies[0].name}`]) {
    const codes = [(await a.get(p)).status, (await a.get(p, T)).status]
    t.check(`${p.replace(/examlock-.*/, ':name')} refuses visitors and teachers`, codes.join() === '401,403', codes.join())
  }
  t.check('only listed copies can be downloaded', (await a.get(`/api/admin/backups/${encodeURIComponent('../test.db')}`, ADMIN)).status === 404)

  t.section('Restoring')
  await a.del(`/api/exams/${exam.id}`, T)
  t.check('the exam is gone', (await a.get(`/api/exams/${exam.id}`, T)).status === 404)
  await srv.stop({ keep: true })
  fs.writeFileSync(path.join(dir, 'restore.db'), files['examlock.db'].subarray(0, 9000))
  srv = await startServer({ admin: true, dir })
  a = api(srv.base)
  t.check('a cut-off file is refused and the current data stays', srv.log().includes('restore.db was not used') && (await a.get('/api/exams', T)).body?.length === 0, srv.log())
  await srv.stop({ keep: true })
  fs.writeFileSync(path.join(dir, 'restore.db'), files['examlock.db'])
  // As if the old server had crashed while writing.
  fs.writeFileSync(path.join(dir, 'test.db-journal'), 'left over')
  srv = await startServer({ admin: true, dir })
  a = api(srv.base)
  t.check('the server says it restored', srv.log().includes('Restored the database from restore.db'), srv.log())
  t.check('the exam and its submission are back', (await a.get(`/api/exams/${exam.id}`, T)).body?.title === 'Before the loss' && sql(srv, 'SELECT * FROM submissions').length === 1)
  const left = fs.readdirSync(dir)
  t.check('the replaced database is kept, with its journal', left.filter(f => /^before-restore-.*\.db(-journal)?$/.test(f)).length === 2, left.join())
  t.check('it is restored only once', !left.includes('restore.db'))

  t.section('After a few nights')
  await srv.stop({ keep: true })
  const backups = path.join(dir, 'backups')
  const [first] = fs.readdirSync(backups)
  for (let d = 1; d <= 7; d++) fs.copyFileSync(path.join(backups, first), path.join(backups, `examlock-2026-01-0${d}T10-00.db.gz`))
  fs.rmSync(path.join(backups, first))
  srv = await startServer({ admin: true, dir })
  a = api(srv.base)
  ADMIN = await loginAdmin(a)
  for (let i = 0; i < 50 && (await nightlyList()).copies[0].name.includes('2026-01-07'); i++) await sleep(100)
  await sleep(200)
  list = await nightlyList()
  t.check('the new copy replaces the oldest', list.copies.length === 7 && list.copies.at(-1).name.includes('2026-01-02'), list.copies.map(c => c.name).join())
  const night = await a.raw(`/api/admin/backups/${list.copies[0].name}`, {}, ADMIN)
  fs.writeFileSync(taken, Buffer.from(await night.arrayBuffer()))
  const nightDb = new Database(taken, { readonly: true })
  t.check('a nightly copy downloads as a working database', nightDb.prepare('SELECT title FROM exams').get()?.title === 'Before the loss')
  nightDb.close()
} finally {
  await srv.stop()
}
process.exit(t.done('backup') ? 1 : 0)
