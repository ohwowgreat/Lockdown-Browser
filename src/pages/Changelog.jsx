import React, { useEffect } from 'react'
import { Link } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { changelog } from '../changelog'
import styles from './Changelog.module.css'

// Dates are plain days, so they are formatted in UTC, the zone they parse in.
const formatDate = date => new Date(date).toLocaleDateString('en-US', {
  year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC',
})

export default function Changelog() {
  const { teacher } = useAuth()
  // Coming from a scrolled dashboard, the browser would keep that position.
  useEffect(() => { window.scrollTo(0, 0) }, [])

  return (
    <main className={styles.page}>
      <Link className={styles.back} to={teacher ? '/teacher' : '/'}>
        ← {teacher ? 'Back to dashboard' : 'Back to home'}
      </Link>
      <h1>Changelog</h1>
      <p className={styles.intro}>What’s new and improved in ExamLock.</p>
      {changelog.map(({ date, title, changes }) => (
        <section key={date} className={styles.entry}>
          <time className={styles.date} dateTime={date}>{formatDate(date)}</time>
          <div>
            <h2>{title}</h2>
            <ul>
              {changes.map(change => <li key={change}>{change}</li>)}
            </ul>
          </div>
        </section>
      ))}
    </main>
  )
}
