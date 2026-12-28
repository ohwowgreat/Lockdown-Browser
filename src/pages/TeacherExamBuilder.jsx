import React, { useEffect, useState, useRef } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { v4 as uuid } from 'uuid'
import { useAuth } from '../context/AuthContext'
import { Icon } from '../components/Icon'
import { withoutOption, hasCorrectAnswer } from '../examOptions'
import { MAX_POINTS, parsePoints, questionPoints } from '../../shared/grading'
import styles from './TeacherExamBuilder.module.css'

const QUESTION_TYPES = [
  { value: 'multiple_choice', label: 'Multiple Choice' },
  { value: 'short_answer',    label: 'Short Answer' },
  { value: 'essay',           label: 'Essay' },
  { value: 'drawing',         label: 'Drawing' },
]

const CALC_OPTIONS = [
  { value: 'none',       label: 'No calculator' },
  { value: 'scientific', label: 'Scientific' },
  { value: 'graphing',   label: 'Graphing' },
]

function emptyQuestion() {
  return { id: uuid(), type: 'multiple_choice', text: '', options: ['', '', '', ''], correct: 0, image: null, pdf: null, calculator: 'none', points: 1 }
}

// One attachment per question: an image shown inline, or a PDF the student
// reads in a frame. Uploading a new file replaces whatever was there.
function AttachmentUpload({ image, pdf, onChange, authHeaders }) {
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState('')
  const inputRef = useRef()

  async function handleFile(e) {
    const file = e.target.files[0]
    e.target.value = ''
    if (!file) return
    setUploading(true)
    setError('')
    const fd = new FormData()
    fd.append('file', file)
    try {
      const res = await fetch('/api/upload', { method: 'POST', headers: authHeaders(), body: fd })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || 'Upload failed')
      if (data.kind === 'pdf') onChange({ image: null, pdf: { url: data.url, name: data.name } })
      else onChange({ image: data.url, pdf: null })
    } catch (err) {
      setError(err.message)
    } finally {
      setUploading(false)
    }
  }

  const small = { padding: '0.25rem 0.5rem', fontSize: '0.75rem' }
  return (
    <div className={styles.imageUpload}>
      {image && (
        <div className={styles.imagePreview}>
          <img src={image} alt="Question image" />
          <button className="btn-ghost-danger" onClick={() => onChange({ image: null, pdf: null })} style={small}>Remove</button>
        </div>
      )}
      {pdf && (
        <div className={styles.pdfChip}>
          <Icon.file /><span>{pdf.name || 'Attached PDF'}</span>
          <a href={pdf.url} target="_blank" rel="noreferrer" className="btn-ghost" style={{ ...small, textDecoration: 'none' }}>Open</a>
          <button className="btn-ghost-danger" onClick={() => onChange({ image: null, pdf: null })} style={small}>Remove</button>
        </div>
      )}
      {!image && !pdf && (
        <button
          className="btn-ghost"
          onClick={() => inputRef.current.click()}
          disabled={uploading}
          style={{ fontSize: '0.8125rem' }}
        >
          {uploading ? 'Uploading...' : '+ Add Image or PDF'}
        </button>
      )}
      {error && <p className={styles.hint} style={{ color: 'var(--danger-text)' }}>{error}</p>}
      <input ref={inputRef} type="file" accept="image/*,application/pdf" onChange={handleFile} style={{ display: 'none' }} />
    </div>
  )
}

const DEFAULT_SETTINGS = { navigation: 'track', copy_paste: 'track', log_keystrokes: false }

const NAV_OPTIONS = [
  { value: 'off',   label: 'Off',    desc: 'No detection' },
  { value: 'track', label: 'Track',  desc: 'Flag as violation' },
  { value: 'block', label: 'Block',  desc: 'Show return overlay + flag' },
]

const CP_OPTIONS = [
  { value: 'off',   label: 'Off',    desc: 'Allow freely' },
  { value: 'track', label: 'Track',  desc: 'Allow and log copy and paste' },
  { value: 'block', label: 'Block',  desc: 'Prevent and log copy and paste attempts' },
]

const describe = (options, value) => {
  const o = options.find(x => x.value === value)
  return o ? `${o.label}: ${o.desc}` : ''
}

export default function TeacherExamBuilder() {
  const nav = useNavigate()
  const { id } = useParams()
  const { authHeaders } = useAuth()
  const isEdit = Boolean(id)

  const [title, setTitle] = useState('')
  const [timeLimit, setTimeLimit] = useState(0)
  const [questions, setQuestions] = useState([emptyQuestion()])
  const [settings, setSettings] = useState(DEFAULT_SETTINGS)
  const [saving, setSaving] = useState(false)
  const [loaded, setLoaded] = useState(!isEdit)   // saving before the exam loads would overwrite it
  const [error, setError] = useState('')

  const [problem, setProblem] = useState(null)   // { field, message }: what stopped the last save
  const [removed, setRemoved] = useState(null)   // { question, idx }: the last deleted question, for Undo

  useEffect(() => {
    if (!removed) return
    const t = setTimeout(() => setRemoved(null), 10000)
    return () => clearTimeout(t)
  }, [removed])

  function setSetting(key, value) {
    setSettings(s => ({ ...s, [key]: value }))
  }

  useEffect(() => {
    if (!isEdit) return
    fetch(`/api/exams/${id}`, { headers: authHeaders() })
      .then(async r => {
        const data = await r.json().catch(() => ({}))
        if (!r.ok) throw new Error(data.error || `error ${r.status}`)
        return data
      })
      .then(data => {
        setTitle(data.title)
        setTimeLimit(data.time_limit)
        setQuestions(data.questions.map(q => ({ ...q, points: questionPoints(q) })))
        if (data.settings) setSettings(data.settings)
        setLoaded(true)
      })
      .catch(err => setError(`This exam could not be loaded (${err.message}). Reload the page to try again.`))
  }, [id])

  function updateQuestion(qid, patch) {
    setQuestions(qs => qs.map(q => q.id === qid ? { ...q, ...patch } : q))
  }

  function updateOption(qid, idx, value) {
    setQuestions(qs => qs.map(q => {
      if (q.id !== qid) return q
      const options = [...q.options]
      options[idx] = value
      return { ...q, options }
    }))
  }

  function addOption(qid) {
    setQuestions(qs => qs.map(q => q.id === qid ? { ...q, options: [...q.options, ''] } : q))
  }

  function removeOption(qid, idx) {
    setQuestions(qs => qs.map(q => (q.id === qid ? withoutOption(q, idx) : q)))
  }

  function moveQuestion(idx, dir) {
    const next = [...questions]
    const swap = idx + dir
    ;[next[idx], next[swap]] = [next[swap], next[idx]]
    setQuestions(next)
  }

  function removeQuestion(qid) {
    const idx = questions.findIndex(q => q.id === qid)
    setRemoved({ question: questions[idx], idx })
    setQuestions(qs => qs.filter(q => q.id !== qid))
  }

  function undoRemove() {
    setQuestions(qs => [...qs.slice(0, removed.idx), removed.question, ...qs.slice(removed.idx)])
    setRemoved(null)
  }

  // Says what is wrong, then takes the teacher to the field and marks it.
  function refuse(field, message) {
    alert(message)
    setProblem({ field, message })
    const el = document.getElementById(field)
    el?.scrollIntoView({ block: 'center' })
    el?.focus({ preventScroll: true })
  }
  const marks = field => (problem?.field === field ? { 'aria-invalid': true, 'aria-describedby': `${field}-problem` } : {})
  const problemAt = field => problem?.field === field && <p id={`${field}-problem`} className={styles.problem}>{problem.message}</p>

  async function save() {
    setProblem(null)
    if (!title.trim()) { refuse('exam-title', 'Please add a title'); return }
    const noText = questions.find(q => !q.text.trim())
    if (noText) { refuse(`text-${noText.id}`, 'All questions need text'); return }
    const unmarked = questions.findIndex(q => q.type === 'multiple_choice' && !hasCorrectAnswer(q))
    if (unmarked !== -1) { refuse(`correct-${questions[unmarked].id}`, `Choose the correct answer for question ${unmarked + 1}`); return }
    const noPoints = questions.findIndex(q => parsePoints(q.points) === null)
    if (noPoints !== -1) { refuse(`points-${questions[noPoints].id}`, `Enter the points for question ${noPoints + 1}: 0 to ${MAX_POINTS}, with at most 2 decimals`); return }
    setSaving(true)
    setError('')
    const body = { title, questions: questions.map(q => ({ ...q, points: parsePoints(q.points) })), time_limit: Number(timeLimit), settings }
    try {
      const res = await fetch(isEdit ? `/api/exams/${id}` : '/api/exams', {
        method: isEdit ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify(body),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(data.error || `error ${res.status}`)
      }
    } catch (err) {
      // Stay here: leaving would throw the teacher's edits away.
      setError(`Not saved (${err.message}). Your changes are still on this page. Please try again.`)
      setSaving(false)
      return
    }
    nav('/teacher')
  }

  return (
    <div className={styles.wrap}>
      <header className={styles.header}>
        <button className="btn-ghost" onClick={() => nav('/teacher')}>← Back</button>
        <h1>{isEdit ? 'Edit Exam' : 'New Exam'}</h1>
        <button className="btn-primary" onClick={save} disabled={saving || !loaded}>
          {saving ? 'Saving...' : 'Save Exam'}
        </button>
        {error && <p className={styles.errorBar} role="alert">{error}</p>}
      </header>

      <main className={styles.main} onChange={() => setProblem(null)}>
        <div className="card">
          <div className={styles.row}>
            <div style={{ flex: 2 }}>
              <label htmlFor="exam-title">Exam Title</label>
              <input id="exam-title" value={title} onChange={e => setTitle(e.target.value)} placeholder="e.g. Chapter 5 Quiz" {...marks('exam-title')} />
              {problemAt('exam-title')}
            </div>
            <div style={{ flex: 1 }}>
              <label htmlFor="exam-time">Time Limit (minutes, 0 = none)</label>
              <input id="exam-time" type="number" min="0" value={timeLimit} onChange={e => setTimeLimit(e.target.value)} />
            </div>
          </div>
        </div>

        <div className="card" style={{ marginTop: '1rem' }}>
          <p className={styles.sectionLabel}>Restrictions</p>
          <div className={styles.restrictions}>

            <div className={styles.restrictionRow}>
              <div className={styles.restrictionText}>
                <span className={styles.restrictionLabel}>Navigation away</span>
                <span className={styles.restrictionDesc}>
                  What happens when a student switches tabs, windows or apps
                </span>
                <span className={styles.restrictionNow} role="status">{describe(NAV_OPTIONS, settings.navigation)}</span>
              </div>
              <div className={styles.segmented}>
                {NAV_OPTIONS.map(o => (
                  <button
                    key={o.value}
                    className={`${styles.seg} ${settings.navigation === o.value ? styles.segActive : ''}`}
                    onClick={() => setSetting('navigation', o.value)}
                    aria-pressed={settings.navigation === o.value}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
            </div>

            <div className={styles.restrictionRow}>
              <div className={styles.restrictionText}>
                <span className={styles.restrictionLabel}>Copy &amp; Paste</span>
                <span className={styles.restrictionDesc}>
                  Track and Block let you review text students try to paste into answers.
                </span>
                <span className={styles.restrictionNow} role="status">{describe(CP_OPTIONS, settings.copy_paste)}</span>
              </div>
              <div className={styles.segmented}>
                {CP_OPTIONS.map(o => (
                  <button
                    key={o.value}
                    className={`${styles.seg} ${settings.copy_paste === o.value ? styles.segActive : ''}`}
                    onClick={() => setSetting('copy_paste', o.value)}
                    aria-pressed={settings.copy_paste === o.value}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
            </div>

            <div className={`${styles.restrictionRow}`} style={{ borderBottom: 'none' }}>
              <div className={styles.restrictionText}>
                <span className={styles.restrictionLabel} id="keystrokes-label">Keystroke logging</span>
                <span className={styles.restrictionDesc} id="keystrokes-desc">Record all keys pressed during the exam. Students see a notice when this is on.</span>
              </div>
              <button
                type="button"
                className={`${styles.toggle} ${settings.log_keystrokes ? styles.toggleOn : ''}`}
                onClick={() => setSetting('log_keystrokes', !settings.log_keystrokes)}
                role="switch"
                aria-checked={Boolean(settings.log_keystrokes)}
                aria-labelledby="keystrokes-label"
                aria-describedby="keystrokes-desc"
              >
                <span className={styles.toggleThumb} />
              </button>
            </div>

          </div>
        </div>

        <div className={`card ${styles.disclosure}`} style={{ marginTop: '1rem' }}>
          <p className={styles.sectionLabel}>What ExamLock can and cannot detect</p>
          <div className={styles.disclosureCols}>
            <div>
              <p className={styles.disclosureHead}>Detected and shown in the monitor</p>
              <ul className={styles.disclosureList}>
                <li>Switching to another tab, window or app, after a short grace period</li>
                <li>Leaving fullscreen, and repeated brief exits</li>
                <li>Copy and paste, and keystrokes if logging is on</li>
                <li>A browser window much smaller than the screen, or a second display</li>
                <li>Connection drops, reconnects, and duplicate submissions</li>
              </ul>
            </div>
            <div>
              <p className={styles.disclosureHead}>Not detectable from a web page</p>
              <ul className={styles.disclosureList}>
                <li>Apps or overlays that float over the browser without taking focus</li>
                <li>A phone or any second device</li>
                <li>What is shown on a second display</li>
                <li>Browser extensions that stay away from the answer fields</li>
              </ul>
              <p className={styles.disclosureNote}>Use the environment flags as a prompt to look, and walk the room.</p>
            </div>
          </div>
        </div>

        {questions.map((q, idx) => (
          <div key={q.id} className="card" style={{ marginTop: '1rem' }}>
            <div className={styles.qHeader}>
              <span className={styles.qNum}>Q{idx + 1}</span>
              <select aria-label={`Type of question ${idx + 1}`} value={q.type} onChange={e => updateQuestion(q.id, { type: e.target.value })} style={{ width: 'auto' }}>
                {QUESTION_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
              </select>
              <select
                value={q.calculator || 'none'}
                onChange={e => updateQuestion(q.id, { calculator: e.target.value })}
                style={{ width: 'auto' }}
                aria-label={`Calculator for question ${idx + 1}`}
              >
                {CALC_OPTIONS.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
              </select>
              <label className={styles.points}>
                <input
                  id={`points-${q.id}`}
                  {...marks(`points-${q.id}`)}
                  inputMode="decimal"
                  autoComplete="off"
                  value={q.points}
                  onChange={e => updateQuestion(q.id, { points: e.target.value })}
                  aria-label={`Points for question ${idx + 1}`}
                />
                {String(q.points).trim() === '1' ? 'point' : 'points'}
              </label>
              <div className={styles.qActions}>
                <button className="btn-ghost" disabled={idx === 0} aria-label={`Move question ${idx + 1} up`} onClick={() => moveQuestion(idx, -1)}><Icon.up /></button>
                <button className="btn-ghost" disabled={idx === questions.length - 1} aria-label={`Move question ${idx + 1} down`} onClick={() => moveQuestion(idx, 1)}><Icon.down /></button>
                <button className="btn-ghost-danger" aria-label={`Delete question ${idx + 1}`} title="Delete question" onClick={() => removeQuestion(q.id)} disabled={questions.length === 1}><Icon.trash /></button>
              </div>
            </div>

            {problemAt(`points-${q.id}`)}

            <div style={{ marginTop: '0.75rem' }}>
              <label htmlFor={`text-${q.id}`}>Question</label>
              <textarea id={`text-${q.id}`} {...marks(`text-${q.id}`)} rows={2} value={q.text} onChange={e => updateQuestion(q.id, { text: e.target.value })} placeholder="Enter your question..." />
              {problemAt(`text-${q.id}`)}
            </div>

            <AttachmentUpload
              image={q.image}
              pdf={q.pdf}
              onChange={patch => updateQuestion(q.id, patch)}
              authHeaders={authHeaders}
            />

            {q.type === 'multiple_choice' && (
              <div className={styles.options} role="group" aria-labelledby={`options-${q.id}`}>
                <p className={styles.groupLabel} id={`options-${q.id}`}>Answer Options</p>
                {problemAt(`correct-${q.id}`)}
                {q.options.map((opt, i) => (
                  <div key={i} className={styles.optionRow}>
                    <input type="radio" id={i === 0 ? `correct-${q.id}` : undefined} name={`correct-${q.id}`} aria-label={`Option ${i + 1} is correct`} checked={q.correct === i} onChange={() => updateQuestion(q.id, { correct: i })} title="Mark as correct" />
                    <input aria-label={`Option ${i + 1}`} value={opt} onChange={e => updateOption(q.id, i, e.target.value)} placeholder={`Option ${i + 1}`} />
                    <button className="btn-ghost" onClick={() => removeOption(q.id, i)} disabled={q.options.length <= 2} aria-label={`Delete option ${i + 1}`}><Icon.close /></button>
                  </div>
                ))}
                <button className="btn-ghost" onClick={() => addOption(q.id)} style={{ marginTop: '0.25rem' }}>+ Add Option</button>
                <p className={styles.hint}>Select the radio button next to the correct answer</p>
              </div>
            )}

            {q.type === 'drawing' && (
              <p className={styles.hint} style={{ marginTop: '0.75rem' }}>
                Students will draw their answer on a canvas.
              </p>
            )}
          </div>
        ))}

        <button
          className="btn-ghost"
          style={{ marginTop: '1rem', width: '100%', padding: '0.75rem' }}
          onClick={() => setQuestions([...questions, emptyQuestion()])}
        >
          + Add Question
        </button>
        <p className={styles.hint} style={{ textAlign: 'center' }}>
          Total: {Math.round(questions.reduce((n, q) => n + (parsePoints(q.points) ?? 0), 0) * 100) / 100} points. Multiple choice is graded automatically. You grade the rest under Submissions.
        </p>
      </main>

      <div role="status">
        {removed && (
          <div className={styles.undo}>
            Question {removed.idx + 1} deleted
            <button onClick={undoRemove}>Undo</button>
          </div>
        )}
      </div>
    </div>
  )
}
