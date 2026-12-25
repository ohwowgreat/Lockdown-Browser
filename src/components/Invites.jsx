import React, { useEffect, useState } from 'react'
import AccountLink from './AccountLink'
import styles from './Invites.module.css'

const day = at => new Date(at).toLocaleDateString([], { dateStyle: 'medium' })

export default function Invites({ call }) {
  const [invites, setInvites] = useState([])
  const [note, setNote] = useState('')
  const [link, setLink] = useState(null)

  const load = () => call('GET', '/api/admin/invites').then(list => list && setInvites(list))
  useEffect(() => { load() }, [])

  async function create(e) {
    e.preventDefault()
    const created = await call('POST', '/api/admin/invites', { note })
    if (!created) return
    setLink({ ...created, note })
    setNote('')
    load()
  }

  async function cancel(id) {
    if (!await call('DELETE', `/api/admin/invites/${id}`)) return
    setLink(null)
    load()
  }

  return (
    <section style={{ marginTop: '2rem' }}>
      <h2>Invite a teacher</h2>
      <div className={`card ${styles.card}`}>
        <form className={styles.form} onSubmit={create}>
          <input value={note} onChange={e => setNote(e.target.value)} maxLength={100} placeholder="Who is it for? (optional)" aria-label="Who is it for?" />
          <button className="btn-primary" type="submit">Create invitation</button>
        </form>
        {link && (
          <AccountLink key={link.token} kind="invite" link={link}>
            Send this link{link.note ? ` to ${link.note}` : ''} to create a teacher account.
          </AccountLink>
        )}
        {invites.map(i => (
          <div key={i.id} className={styles.invite}>
            <span>{i.note || 'Invitation'} · not used yet · expires {day(i.expires_at)}</span>
            <button className="btn-ghost" aria-label={`Cancel ${i.note || 'invitation'}`} onClick={() => cancel(i.id)}>Cancel</button>
          </div>
        ))}
      </div>
    </section>
  )
}
