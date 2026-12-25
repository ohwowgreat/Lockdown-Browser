// Backups of the database and the uploaded question files.
//
// - A compressed copy of the database every night, in `backups/` beside it.
// - A download for the admin: database, uploads and restore steps in one zip.
// - Restoring: a file named `restore.db` beside the database replaces it at the
//   next start. The replaced database is kept as `before-restore-<time>.db`.
import Database from 'better-sqlite3'
import yazl from 'yazl'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { pipeline } from 'node:stream/promises'

const HOUR = 60 * 60 * 1000
const NIGHT_HOUR_UTC = 10          // 2 or 3 am Pacific, 5 or 6 am Eastern
const KEEP = 7
const MAX_SHARE = 0.25             // of the disk, for all copies together
const MIN_FREE_SHARE = 0.1         // of the disk, left over for the exams themselves
const COPY_NAME = /^examlock-(\d{4}-\d\d-\d\d)T(\d\d)-(\d\d)\.db\.gz$/

const stamp = at => new Date(at).toISOString().slice(0, 16).replace(':', '-')

// A copy is due when none was made since the last time the night hour passed,
// so one missed while the server was down is made at the next start.
export function isDue(lastAt, now) {
  const night = new Date(now)
  night.setUTCHours(NIGHT_HOUR_UTC, 0, 0, 0)
  const lastNight = night.getTime() > now ? night.getTime() - 24 * HOUR : night.getTime()
  return !lastAt || lastAt < lastNight
}

// Students' answers go to the same disk, so copies must never fill it. Given
// the existing copies (newest first) and the size of a new one, returns the
// copies to delete afterwards, or null when there is no room for the new one.
export function planCopies(copies, size, { total, free }) {
  if (free - size < total * MIN_FREE_SHARE) return null
  let used = size
  let full = false
  return copies.filter((copy, i) => {
    used += copy.size
    full ||= i >= KEEP - 1 || used > total * MAX_SHARE
    return full
  })
}

// Throws unless the file is an undamaged ExamLock database.
function verify(file) {
  const db = new Database(file, { readonly: true, fileMustExist: true })
  try {
    const result = db.pragma('quick_check', { simple: true })
    if (result !== 'ok') throw new Error(`the database is damaged (${result})`)
    db.prepare('SELECT 1 FROM teachers, exams, sessions, submissions LIMIT 1').get()
  } finally { db.close() }
}

export function applyRestore(dbPath) {
  const dir = path.dirname(dbPath)
  const restore = path.join(dir, 'restore.db')
  if (!fs.existsSync(restore)) return
  try {
    verify(restore)
  } catch (err) {
    console.error(`restore.db was not used, and the current database is unchanged: ${err.message}`)
    return
  }
  const old = path.join(dir, `before-restore-${stamp(Date.now())}-${process.pid}.db`)
  // A journal belongs to its database: left behind, it would be applied to the
  // restored one. It moves first, so stopping halfway cannot cause that.
  for (const suffix of ['-journal', '-wal', '-shm', '']) {
    if (fs.existsSync(dbPath + suffix)) fs.renameSync(dbPath + suffix, old + suffix)
  }
  fs.renameSync(restore, dbPath)
  console.log(`Restored the database from restore.db. The previous one is kept as ${path.basename(old)}`)
}

const restoreSteps = dbPath => `HOW TO RESTORE THIS BACKUP

This file holds student names and answers. Keep it private.

Restoring replaces everything in ExamLock with what is in this backup. Do it
outside exam time.

1. Unzip the backup.
2. Copy examlock.db to the server, into the same folder as the current
   database, under the name restore.db:
     ${path.join(path.dirname(path.resolve(dbPath)), 'restore.db')}
   On Railway, with its command line tool, if that folder is the volume:
     railway volume files upload ./examlock.db /restore.db
3. If question images or PDFs are missing too, copy the files in uploads/ into
   the server's uploads folder.
4. Restart ExamLock. Its log says "Restored the database from restore.db".

The replaced database stays in the same folder as before-restore-<time>.db.
Delete it once you are sure you do not need it.
`

export function setupBackups({ app, db, dbPath, uploadsDir, requireAdmin }) {
  const dir = path.join(path.dirname(dbPath), 'backups')
  let lastError = null
  let running = false

  function listCopies() {
    if (!fs.existsSync(dir)) return []
    return fs.readdirSync(dir).flatMap(name => {
      const m = COPY_NAME.exec(name)
      return m ? [{ name, at: Date.parse(`${m[1]}T${m[2]}:${m[3]}Z`), size: fs.statSync(path.join(dir, name)).size }] : []
    }).sort((x, y) => y.at - x.at)
  }

  // A consistent copy taken while exams go on, in a temporary folder that is
  // not on the database's disk where the two differ.
  async function withSnapshot(use) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'examlock-backup-'))
    try {
      const file = path.join(tmp, 'examlock.db')
      await db.backup(file)
      verify(file)
      return await use(file, tmp)
    } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
  }

  async function nightly() {
    const now = Date.now()
    if (running || !isDue(listCopies()[0]?.at, now)) return
    running = true
    const partial = path.join(dir, 'unfinished.tmp')
    try {
      fs.mkdirSync(dir, { recursive: true })
      await withSnapshot(async (file, tmp) => {
        const gz = path.join(tmp, 'copy.gz')
        await pipeline(fs.createReadStream(file), zlib.createGzip(), fs.createWriteStream(gz))
        const { size } = fs.statSync(gz)
        const disk = fs.statfsSync(dir)
        const old = planCopies(listCopies(), size, { total: disk.blocks * disk.bsize, free: disk.bavail * disk.bsize })
        if (!old) throw new Error('not enough free space on the disk')
        // Old copies go only once the new one is complete.
        await fs.promises.copyFile(gz, partial)
        fs.renameSync(partial, path.join(dir, `examlock-${stamp(now)}.db.gz`))
        for (const copy of old) fs.rmSync(path.join(dir, copy.name), { force: true })
      })
      lastError = null
    } catch (err) {
      lastError = err.message
      console.error(`Nightly backup failed: ${err.message}`)
    } finally {
      running = false
      fs.rmSync(partial, { force: true })
    }
  }

  function sendAs(res, filename, type) {
    res.setHeader('Content-Type', type)
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`)
    res.setHeader('Cache-Control', 'no-store')
  }

  // If a download fails before anything was sent the admin gets the reason.
  // After that the connection is cut, so a partial file is never taken for a
  // complete one.
  function downloadFailed(res, err) {
    if (res.destroyed) return
    console.error(`Backup download failed: ${err.message}`)
    if (res.headersSent) return res.destroy()
    res.removeHeader('Content-Disposition')
    res.status(500).json({ error: `The backup could not be made: ${err.message}` })
  }

  app.get('/api/admin/backups', requireAdmin, (req, res) => {
    res.json({ copies: listCopies(), error: lastError })
  })

  app.get('/api/admin/backups/:name', requireAdmin, async (req, res) => {
    const copy = listCopies().find(c => c.name === req.params.name)
    if (!copy) return res.status(404).json({ error: 'Backup not found' })
    sendAs(res, copy.name.replace(/\.gz$/, ''), 'application/octet-stream')
    try {
      await pipeline(fs.createReadStream(path.join(dir, copy.name)), zlib.createGunzip(), res)
    } catch (err) { downloadFailed(res, err) }
  })

  app.get('/api/admin/backup', requireAdmin, async (req, res) => {
    try {
      await withSnapshot(async file => {
        const zip = new yazl.ZipFile()
        zip.on('error', err => zip.outputStream.destroy(err))
        zip.addFile(file, 'examlock.db')
        zip.addBuffer(Buffer.from(restoreSteps(dbPath)), 'HOW-TO-RESTORE.txt')
        for (const entry of fs.readdirSync(uploadsDir, { withFileTypes: true })) {
          // Images and PDFs are compressed already.
          if (entry.isFile()) zip.addFile(path.join(uploadsDir, entry.name), `uploads/${entry.name}`, { compress: false })
        }
        zip.end()
        sendAs(res, `examlock-backup-${stamp(Date.now())}.zip`, 'application/zip')
        await pipeline(zip.outputStream, res)
      })
    } catch (err) { downloadFailed(res, err) }
  })

  nightly()
  setInterval(nightly, 10 * 60 * 1000).unref()
}
