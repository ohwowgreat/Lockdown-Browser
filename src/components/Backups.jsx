import React, { useEffect, useState } from 'react'
import styles from './Backups.module.css'

const when = at => new Date(at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
const mb = bytes => `${Math.max(bytes / 1024 / 1024, 0.1).toFixed(1)} MB`

export default function Backups({ authHeaders }) {
  const [info, setInfo] = useState(null)
  const [busy, setBusy] = useState(null)
  const [error, setError] = useState('')

  useEffect(() => {
    fetch('/api/admin/backups', { headers: authHeaders() })
      .then(r => { if (!r.ok) throw new Error(); return r.json() })
      .then(setInfo)
      .catch(() => setError('The list of nightly copies could not be loaded.'))
  }, [])

  async function download(url, filename) {
    setBusy(url)
    setError('')
    try {
      const res = await fetch(url, { headers: authHeaders() })
      if (!res.ok) throw new Error((await res.json().catch(() => null))?.error)
      const name = /filename="([^"]+)"/.exec(res.headers.get('Content-Disposition') || '')?.[1]
      const href = URL.createObjectURL(await res.blob())
      const link = document.createElement('a')
      link.href = href
      link.download = name || filename
      link.click()
      setTimeout(() => URL.revokeObjectURL(href), 60000)
    } catch (err) {
      // fetch reports a cut connection as a TypeError with a technical message.
      setError((!(err instanceof TypeError) && err.message) || 'The download did not finish. Try again.')
    } finally { setBusy(null) }
  }

  const copies = info?.copies || []
  return (
    <section className={styles.section}>
      <h2>Backups</h2>
      <div className={`card ${styles.card}`}>
        <div className={styles.row}>
          <div>
            <div className={styles.title}>Full backup</div>
            <p className={styles.note}>
              The database and all uploaded files in one zip, with restore steps. It contains
              student names and answers, so keep it private.
            </p>
          </div>
          <button className="btn-primary" disabled={busy !== null} onClick={() => download('/api/admin/backup', 'examlock-backup.zip')}>
            {busy === '/api/admin/backup' ? 'Preparing…' : 'Download full backup'}
          </button>
        </div>
        {error && <p className={styles.error} role="alert">{error}</p>}
        {info?.error && <p className={styles.error} role="alert">The last nightly copy failed: {info.error}</p>}
        {info && (
          <details className={styles.nightly}>
            <summary>
              {copies.length ? `Last nightly copy: ${when(copies[0].at)} (${copies.length} kept)` : 'No nightly copy yet'}
            </summary>
            <p className={styles.note}>Database only, stored on the server next to the original.</p>
            {copies.map(c => (
              <div key={c.name} className={styles.copy}>
                <span>{when(c.at)} · {mb(c.size)}</span>
                <button className="btn-ghost" disabled={busy !== null} aria-label={`Download the copy from ${when(c.at)}`} onClick={() => download(`/api/admin/backups/${c.name}`, 'examlock.db')}>
                  Download
                </button>
              </div>
            ))}
          </details>
        )}
      </div>
    </section>
  )
}
