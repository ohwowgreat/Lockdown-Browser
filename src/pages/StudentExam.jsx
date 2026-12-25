import React, { useEffect, useState, useCallback, useRef } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { ReactSketchCanvas } from 'react-sketch-canvas'
import { useLockdown } from '../hooks/useLockdown'
import { useAutosave } from '../hooks/useAutosave'
import { useDesmos } from '../hooks/useDesmos'
import { useAuth } from '../context/AuthContext'
import styles from './StudentExam.module.css'

const SAVE_LABELS = { saving: 'Saving…', saved: '✓ Saved', retrying: 'Not saved online yet, retrying…', refused: 'Not saved' }
const CALC_LABELS = { scientific: 'Scientific Calculator', graphing: 'Graphing Calculator' }

function CalculatorPanel({ type }) {
  const { ready, error } = useDesmos()
  const elRef = useRef(null)
  const calcRef = useRef(null)

  useEffect(() => {
    if (!ready || !elRef.current) return
    const Desmos = window.Desmos
    try {
      calcRef.current = type === 'graphing'
        ? Desmos.GraphingCalculator(elRef.current, { settingsMenu: false })
        : Desmos.ScientificCalculator(elRef.current)
    } catch (e) {
      // e.g. calculator type not enabled on the API key
    }
    return () => { calcRef.current?.destroy?.(); calcRef.current = null }
  }, [ready, type])

  if (error) return <p className={styles.drawingSaved} style={{ color: 'var(--muted)' }}>Calculator unavailable (couldn’t load).</p>
  return (
    <div>
      {!ready && <p className={styles.drawingSaved} style={{ color: 'var(--muted)' }}>Loading calculator…</p>}
      <div ref={elRef} className={type === 'graphing' ? styles.calcGraphing : styles.calcScientific} />
    </div>
  )
}

function QuestionCalculator({ type }) {
  const [open, setOpen] = useState(false)
  return (
    <div className={styles.calcWrap}>
      <button
        className="btn-ghost"
        onClick={() => setOpen(o => !o)}
        style={{ fontSize: '0.8125rem' }}
      >
        🧮 {open ? 'Hide' : 'Open'} {CALC_LABELS[type] || 'Calculator'}
      </button>
      {open && <CalculatorPanel type={type} />}
    </div>
  )
}

function DrawingAnswer({ value, onChange }) {
  const canvasRef = useRef(null)
  const [color, setColor] = useState('#000000')
  const [strokeWidth, setStrokeWidth] = useState(4)
  // A drawing restored after a reload. The canvas itself starts empty, so the
  // saved picture goes underneath and is part of every later export; without
  // it the next stroke would replace the student's earlier work.
  const [restored, setRestored] = useState('')
  const lastSavedRef = useRef(null)
  const exportSeqRef = useRef(0)   // only the newest export may be saved

  useEffect(() => {
    if (value && value !== lastSavedRef.current) setRestored(value)
  }, [value])

  function save(data) {
    lastSavedRef.current = data
    onChange(data)
  }

  async function exportPng() {
    if (!canvasRef.current) return
    const seq = ++exportSeqRef.current
    const data = await canvasRef.current.exportImage('png')
    if (seq === exportSeqRef.current) save(data)
  }

  function clear() {
    exportSeqRef.current++
    canvasRef.current?.clearCanvas()
    setRestored('')
    save(null)
  }

  return (
    <div className={styles.drawingWrap}>
      <div className={styles.drawingToolbar}>
        <label style={{ display: 'flex', alignItems: 'center', gap: '0.375rem', fontSize: '0.8125rem' }}>
          Color
          <input type="color" value={color} onChange={e => setColor(e.target.value)} style={{ width: 32, height: 28, padding: 0, border: 'none', cursor: 'pointer' }} />
        </label>
        <label style={{ display: 'flex', alignItems: 'center', gap: '0.375rem', fontSize: '0.8125rem' }}>
          Size
          <input type="range" min="1" max="20" value={strokeWidth} onChange={e => setStrokeWidth(Number(e.target.value))} style={{ width: 80 }} />
        </label>
        <button className="btn-ghost" onClick={clear} style={{ padding: '0.25rem 0.75rem', fontSize: '0.8125rem' }}>Clear</button>
      </div>
      <ReactSketchCanvas
        ref={canvasRef}
        width="100%"
        height="300px"
        strokeWidth={strokeWidth}
        strokeColor={color}
        canvasColor="#ffffff"
        backgroundImage={restored}
        exportWithBackgroundImage
        preserveBackgroundImageAspectRatio="xMinYMin meet"
        style={{ border: '1px solid var(--border)', borderRadius: 'var(--radius)' }}
        onStroke={exportPng}
      />
      {value && <p className={styles.drawingSaved}>✓ Drawing saved</p>}
    </div>
  )
}

// Props that turn off browser/extension writing aids on answer fields.
// Grammarly and similar editor extensions honor these data attributes and
// will NOT attach their (generative-AI) UI to fields that carry them; the
// rest disable native spellcheck/autocomplete/autocorrect suggestions.
const noAssistProps = {
  spellCheck: false,
  autoComplete: 'off',
  autoCorrect: 'off',
  autoCapitalize: 'off',
  'data-gramm': 'false',
  'data-gramm_editor': 'false',
  'data-enable-grammarly': 'false',
}

export default function StudentExam() {
  const nav = useNavigate()
  // When mounted at /teacher/exam/:id/preview, render the exam exactly as a
  // student sees it but with no lockdown, no socket/session, and no submission.
  const { id: previewId } = useParams()
  const preview = Boolean(previewId)
  const { authHeaders } = useAuth()
  const [exam, setExam] = useState(null)
  const [studentName, setStudentName] = useState('')
  const [studentKey, setStudentKey] = useState(null)
  const [sessionId, setSessionId] = useState(null)
  const [answers, setAnswers] = useState({})
  const [deadline, setDeadline] = useState(null)   // epoch ms when time is up
  const [timeLeft, setTimeLeft] = useState(null)   // whole seconds, for display
  const [submitting, setSubmitting] = useState(false)
  const [submitted, setSubmitted] = useState(false)
  const [submitError, setSubmitError] = useState('')   // the server refused; retrying alone won't help
  const [online, setOnline] = useState(typeof navigator === 'undefined' ? true : navigator.onLine)

  // Where answers are mirrored locally so a dropped connection, refresh, or
  // crash never loses work. Keyed per session+student.
  const answersKey = sessionId && studentName ? `ld_answers:${sessionId}:${studentName}` : null

  // Track connectivity so we can show the student whether their work is syncing.
  useEffect(() => {
    const up = () => setOnline(true)
    const down = () => setOnline(false)
    window.addEventListener('online', up)
    window.addEventListener('offline', down)
    return () => { window.removeEventListener('online', up); window.removeEventListener('offline', down) }
  }, [])

  // Preview: load the exam straight from the API (teacher-authed). No session.
  useEffect(() => {
    if (!preview) return
    fetch(`/api/exams/${previewId}`, { headers: authHeaders() })
      .then(r => (r.ok ? r.json() : Promise.reject(new Error('not found'))))
      .then(data => {
        setExam(data)
        setStudentName('Preview')
        if (data.time_limit > 0) setDeadline(Date.now() + data.time_limit * 60 * 1000)
      })
      .catch(() => nav('/teacher'))
  }, [preview, previewId, nav])

  // Load from sessionStorage
  useEffect(() => {
    if (preview) return
    const e = sessionStorage.getItem('exam')
    const n = sessionStorage.getItem('studentName')
    const k = sessionStorage.getItem('studentKey')
    if (!e || !n || !k) { nav('/student'); return }
    const parsed = JSON.parse(e)
    setExam(parsed)
    setStudentName(n)
    setStudentKey(k)
    // Set at the join from the time the server says is left, so a reload
    // resumes the same countdown.
    const due = Number(sessionStorage.getItem('deadline'))
    if (due) setDeadline(due)

    // Use the teacher's active session — do NOT create a new one
    const activeSession = parsed.active_session_id
    if (!activeSession) { nav('/student'); return }
    setSessionId(activeSession)
    sessionStorage.setItem('sessionId', activeSession)
  }, [nav])

  // Restore any locally-saved answers (e.g. after an accidental refresh while
  // offline) once we know which session/student this is.
  useEffect(() => {
    if (!answersKey) return
    try {
      const saved = localStorage.getItem(answersKey)
      if (saved) setAnswers(prev => (Object.keys(prev).length ? prev : JSON.parse(saved)))
    } catch (_) {}
  }, [answersKey])

  // Mirror answers to localStorage on every change so nothing is lost if the
  // network drops or the tab reloads before submission.
  useEffect(() => {
    if (!answersKey || submitted) return
    try { localStorage.setItem(answersKey, JSON.stringify(answers)) } catch (_) {}
  }, [answers, answersKey, submitted])

  // Countdown display, derived from the deadline so it never drifts.
  useEffect(() => {
    if (deadline === null || submitted) return
    const tick = () => setTimeLeft(Math.max(0, Math.ceil((deadline - Date.now()) / 1000)))
    tick()
    const t = setInterval(tick, 500)
    return () => clearInterval(t)
  }, [deadline, submitted])

  const { violations, warningMsg, requestFullscreen, isFullscreen, awayBlocked, setAwayBlocked, paused } = useLockdown({
    sessionId,
    studentName,
    studentKey,
    enabled: Boolean(exam && !submitted && !preview),
    settings: exam?.settings,
  })

  const autosave = useAutosave({
    enabled: Boolean(exam && !submitted && !preview),
    sessionId, studentName, studentKey, answers,
  })

  const submitExam = useCallback(async () => {
    if (submitting || submitted || !sessionId) return
    setSubmitting(true)
    setSubmitError('')
    // Keep retrying through dropped/flaky connections — answers stay saved
    // locally, so the student never loses work waiting for the network.
    const payload = JSON.stringify({ session_id: sessionId, student_name: studentName, student_key: studentKey, answers, violations })
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await fetch('/api/submissions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: payload,
        })
        if (res.ok) break
        // A refusal will be refused again, so tell the student instead of
        // retrying forever. Answers stay saved on this device.
        if (res.status >= 400 && res.status < 500 && res.status !== 408 && res.status !== 429) {
          const data = await res.json().catch(() => ({}))
          setSubmitError(data.error || `The server refused the submission (error ${res.status}).`)
          setSubmitting(false)
          return
        }
        throw new Error(`HTTP ${res.status}`)
      } catch (_) {
        // Wait before retrying (capped), then try again. Loop never gives up.
        await new Promise(r => setTimeout(r, Math.min(2000 * (attempt + 1), 10000)))
      }
    }
    setSubmitted(true)
    try {
      if (answersKey) localStorage.removeItem(answersKey)
    } catch (_) {}
    // Exit fullscreen
    if (document.exitFullscreen) document.exitFullscreen()
    sessionStorage.clear()
    nav('/student/done')
  }, [submitting, submitted, sessionId, studentName, studentKey, answers, violations, answersKey, nav])

  // Time is up: submit whatever is there.
  useEffect(() => {
    if (timeLeft === 0 && !submitted && !submitError && !preview) submitExam()
  }, [timeLeft, submitted, submitError, preview, submitExam])

  function setAnswer(qid, value) {
    setAnswers(a => ({ ...a, [qid]: value }))
  }

  function formatTime(s) {
    const m = Math.floor(s / 60)
    const sec = s % 60
    return `${m}:${String(sec).padStart(2, '0')}`
  }

  if (!exam) return null

  const answered = exam.questions.filter(q => answers[q.id] !== undefined && answers[q.id] !== '').length
  const total = exam.questions.length

  return (
    <div className={styles.wrap}>
      {/* Preview banner — teacher viewing the exam as a student. No lockdown,
          no submission; answers here are not saved. */}
      {preview && (
        <div className={styles.previewBar}>
          👁 Preview mode — this is how students see the exam. Nothing is saved or submitted.
          <button className="btn-primary" onClick={() => nav('/teacher')} style={{ marginLeft: '0.75rem', padding: '0.25rem 0.75rem' }}>
            Exit Preview
          </button>
        </div>
      )}

      {/* Offline banner — reassures the student their work is saved locally */}
      {!online && !submitted && !preview && (
        <div className={styles.offlineBar}>
          ⚠️ You’re offline — keep working. Your answers are saved on this device and will submit once you reconnect.
        </div>
      )}

      {autosave.error && !submitted && <div className={styles.offlineBar} role="alert">⚠️ {autosave.error}</div>}

      {/* Break overlay — teacher granted a pause (e.g. bathroom). Hides the
          exam, suppresses violations, and waits for the teacher to resume. */}
      {paused && !preview && (
        <div className={styles.breakOverlay}>
          <div className={styles.breakBox}>
            <div className={styles.breakIcon}>⏸️</div>
            <h2>Break — paused by your teacher</h2>
            <p>Your exam is on hold. The questions are hidden until your teacher resumes you. The timer keeps running.</p>
          </div>
        </div>
      )}

      {/* Away blocker overlay — shown when navigation=block and student left */}
      {awayBlocked && (
        <div className={styles.awayOverlay}>
          <div className={styles.awayBox}>
            <div className={styles.awayIcon}>🚫</div>
            <h2>You left the exam</h2>
            <p>This has been recorded as a violation. Click the button below to return.</p>
            <button className="btn-primary" onClick={() => { setAwayBlocked(false); requestFullscreen() }}>
              Return to Exam
            </button>
          </div>
        </div>
      )}

      {/* Warning toast */}
      {warningMsg && (
        <div className={styles.warningToast}>{warningMsg}</div>
      )}

      {/* Fullscreen nudge */}
      {!isFullscreen && !submitted && !preview && (
        <div className={styles.fsBar}>
          Exam should be fullscreen.
          <button onClick={requestFullscreen} className="btn-primary" style={{ marginLeft: '0.75rem', padding: '0.25rem 0.75rem' }}>
            Re-enter fullscreen
          </button>
        </div>
      )}

      {/* Name watermark — deters screenshot/photo sharing */}
      {studentName && !preview && <div className={styles.nameWatermark} aria-hidden="true">{studentName}</div>}

      <header className={styles.header}>
        <div className={styles.examTitle}>{exam.title}</div>
        <div className={styles.headerRight}>
          <span className={styles.studentBadge}>👤 {studentName}</span>
          <span className={styles.progress}>{answered}/{total} answered</span>
          {autosave.status && <span className={styles.progress}>{SAVE_LABELS[autosave.status]}</span>}
          {timeLeft !== null && (
            <span className={`${styles.timer} ${timeLeft < 60 ? styles.timerRed : ''}`}>
              ⏱ {formatTime(timeLeft)}
            </span>
          )}
          {violations > 0 && (
            <span className="badge badge-yellow">⚠️ {violations} violation{violations > 1 ? 's' : ''}</span>
          )}
        </div>
      </header>

      <main className={styles.main}>
        {!preview && exam.settings?.log_keystrokes && (
          <p className={styles.pasteNotice}>Keystroke logging is on. Your teacher can see every key you press during this exam.</p>
        )}
        {!preview && exam.settings?.copy_paste !== 'off' && exam.questions.some(q => q.type === 'short_answer' || q.type === 'essay') && (
          <p className={styles.pasteNotice}>Your teacher can review text you try to paste into an answer.</p>
        )}
        {exam.questions.map((q, idx) => (
          <div key={q.id} className={`card ${styles.qCard}`}>
            <p className={styles.qNum}>Question {idx + 1}</p>
            <p className={styles.qText}>{q.text}</p>
            {q.image && <img src={q.image} alt="Question" className={styles.qImage} />}
            {q.pdf && (
              <div className={styles.pdfWrap}>
                <div className={styles.pdfLabel}>📄 {q.pdf.name || 'Attached document'}</div>
                <iframe
                  src={`${q.pdf.url}#toolbar=0&navpanes=0`}
                  title={q.pdf.name || 'Attached document'}
                  className={styles.pdfFrame}
                />
              </div>
            )}

            {q.type === 'multiple_choice' && (
              <div className={styles.options}>
                {q.options.map((opt, i) => (
                  <label key={i} className={`${styles.optLabel} ${answers[q.id] === i ? styles.selected : ''}`}>
                    <input type="radio" name={q.id} checked={answers[q.id] === i} onChange={() => setAnswer(q.id, i)} />
                    <span>{opt}</span>
                  </label>
                ))}
              </div>
            )}

            {q.type === 'short_answer' && (
              <input
                data-answer-question-id={q.id}
                value={answers[q.id] || ''}
                onChange={e => setAnswer(q.id, e.target.value)}
                placeholder="Your answer..."
                className={styles.shortInput}
                {...noAssistProps}
              />
            )}

            {q.type === 'essay' && (
              <textarea
                data-answer-question-id={q.id}
                rows={6}
                value={answers[q.id] || ''}
                onChange={e => setAnswer(q.id, e.target.value)}
                placeholder="Write your answer here..."
                className={styles.essayInput}
                {...noAssistProps}
              />
            )}

            {q.type === 'drawing' && (
              <DrawingAnswer
                value={answers[q.id]}
                onChange={val => setAnswer(q.id, val)}
              />
            )}

            {q.calculator && q.calculator !== 'none' && (
              <QuestionCalculator type={q.calculator} />
            )}
          </div>
        ))}

        {submitError && (
          <p className={styles.submitError} role="alert">
            Your exam was not submitted. {submitError} Your answers are still saved on this device. Keep this page open and tell your teacher.
          </p>
        )}
        <div className={styles.submitRow}>
          {preview ? (
            <button className={`btn-ghost ${styles.submitBtn}`} onClick={() => nav('/teacher')}>
              Exit Preview
            </button>
          ) : (
            <button
              className={`btn-primary ${styles.submitBtn}`}
              onClick={submitExam}
              disabled={submitting}
            >
              {submitting
                ? (online ? 'Submitting…' : 'Waiting for connection — answers saved…')
                : `Submit Exam (${answered}/${total} answered)`}
            </button>
          )}
        </div>
      </main>
    </div>
  )
}
