import React from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { Icon } from '../components/Icon'
import styles from './StudentDone.module.css'

export default function StudentDone() {
  const nav = useNavigate()
  const timeRanOut = useLocation().state?.timeRanOut
  return (
    <div className={styles.wrap}>
      <div className={styles.card}>
        <div className={styles.icon}><Icon.check size={40} /></div>
        <h1>Exam Submitted</h1>
        {timeRanOut && <p><strong>Time ran out, so your exam was handed in for you.</strong></p>}
        <p>Your answers have been sent to your teacher. You can close this window.</p>
        <button className="btn-ghost" onClick={() => nav('/')}>Back to Home</button>
      </div>
    </div>
  )
}
