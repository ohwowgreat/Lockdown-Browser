import React, { useState } from 'react'
import styles from './AccountLink.module.css'

// A one-time link for the admin to pass on. It is shown once: the server
// keeps only a hash of it.
export default function AccountLink({ kind, link, children }) {
  const [copied, setCopied] = useState(null)
  const url = `${window.location.origin}/teacher/${kind}#${link.token}`
  const until = new Date(link.expires_at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })

  async function copy() {
    try { await navigator.clipboard.writeText(url); setCopied(true) } catch { setCopied(false) }
  }

  return (
    <div className={styles.box}>
      <p>{children} It works once, until {until}, and is not shown again.</p>
      <div className={styles.row}>
        <input readOnly value={url} aria-label="Link" onFocus={e => e.target.select()} />
        <button className="btn-primary" onClick={copy}>{copied ? 'Copied' : 'Copy link'}</button>
      </div>
      {copied === false && <p role="alert">Could not copy. Select the link and copy it yourself.</p>}
    </div>
  )
}
