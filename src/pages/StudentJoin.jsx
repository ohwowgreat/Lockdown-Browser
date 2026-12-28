import React, { useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { v4 as uuid } from 'uuid'
import { normalizeStudentName } from '../../shared/studentName.js'
import styles from './StudentJoin.module.css'

// This browser's proof that it is the one that joined under a name. Kept in
// localStorage so the same student can rejoin after closing the tab.
function studentKeyFor(sessionId, name) {
  const slot = `ld_key:${sessionId}:${name}`
  try {
    const saved = localStorage.getItem(slot)
    if (saved) return saved
  } catch (_) {}
  const key = uuid()
  try { localStorage.setItem(slot, key) } catch (_) {}
  return key
}

export default function StudentJoin() {
  const nav = useNavigate()
  const [params] = useSearchParams()
  // A QR code or shared link carries the code, so the student only types a name.
  const [code, setCode] = useState((params.get('code') || '').toUpperCase())
  const [name, setName] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  async function join() {
    const wantedName = normalizeStudentName(name)
    if (!code.trim() || !wantedName) { setError('Please enter both your name and the exam code.'); return }
    setLoading(true)
    setError('')
    try {
      const res = await fetch(`/api/exams/code/${code.trim()}`)
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        setError(data.error || 'Invalid exam code. Check with your teacher.')
        setLoading(false)
        return
      }
      const { active_session_id: sessionId } = await res.json()
      const studentKey = studentKeyFor(sessionId, wantedName)
      const joined = await fetch(`/api/sessions/${sessionId}/students`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ student_name: wantedName, student_key: studentKey }),
      })
      const joinedData = await joined.json().catch(() => ({}))
      if (!joined.ok) {
        setError(joinedData.error || 'Could not join the exam. Please try again.')
        setLoading(false)
        return
      }
      // Store in session storage so StudentExam can pick it up
      // Saved answers from the server are for a new device, or a browser that
      // lost its copy. Otherwise the copy here is at least as recent.
      if (joinedData.saved_answers) {
        const slot = `ld_answers:${sessionId}:${joinedData.student_name}`
        if (joinedData.new_device || !localStorage.getItem(slot)) localStorage.setItem(slot, JSON.stringify(joinedData.saved_answers))
      }
      sessionStorage.clear()
      sessionStorage.setItem('exam', JSON.stringify(joinedData.exam))
      sessionStorage.setItem('studentName', joinedData.student_name)
      sessionStorage.setItem('studentKey', studentKey)
      if (joinedData.time_left_ms !== null) sessionStorage.setItem('deadline', String(Date.now() + joinedData.time_left_ms))
      nav('/student/exam')
    } catch {
      setError('Could not connect. Make sure you are on the same network as your teacher.')
      setLoading(false)
    }
  }

  return (
    <div className={styles.wrap}>
      <div className={styles.card}>
        <div className={styles.logo}>Exam<span>Lock</span></div>
        <h1>Join Exam</h1>
        <p className={styles.sub}>Enter the code your teacher gave you</p>

        <div className={styles.field}>
          <label htmlFor="join-name">Your Name</label>
          <input
            id="join-name"
            value={name}
            onChange={e => setName(e.target.value)}
            placeholder="First and Last Name"
            onKeyDown={e => e.key === 'Enter' && join()}
          />
        </div>

        <div className={styles.field}>
          <label htmlFor="join-code">Exam Code</label>
          <input
            id="join-code"
            autoComplete="off"
            value={code}
            onChange={e => setCode(e.target.value.toUpperCase())}
            placeholder="e.g. AB3X7K"
            className={styles.codeInput}
            maxLength={8}
            onKeyDown={e => e.key === 'Enter' && join()}
          />
        </div>

        {error && <p className={styles.error} role="alert">{error}</p>}

        <p className={styles.rules}>
          Once you start, the exam will go fullscreen. Switching tabs or windows will be flagged as a violation.
        </p>

        <button className={`btn-primary ${styles.joinBtn}`} onClick={join} disabled={loading}>
          {loading ? 'Joining...' : 'Join Exam →'}
        </button>
      </div>
    </div>
  )
}
