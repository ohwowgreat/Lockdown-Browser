import React, { useEffect, useRef, useState } from 'react'
import { parsePoints } from '../../shared/grading'
import styles from './GradeInput.module.css'

// The points box for one written answer or drawing. It saves on Enter, when
// the box is left, and when the submission is closed. `result` comes from
// gradeAnswer, and `onSave` throws when the points could not be stored.
export default function GradeInput({ label, result, onSave }) {
  const { max, points, blank, outdated } = result
  const stored = points === null || blank ? '' : String(points)
  const [text, setText] = useState(stored)
  const [status, setStatus] = useState('')   // '', 'saving', 'saved'
  const [error, setError] = useState('')
  const inputRef = useRef()
  const latest = useRef({})
  latest.current = { text, stored, onSave, max }
  const queue = useRef(Promise.resolve())   // one save at a time, in order
  const sent = useRef(stored)
  const mounted = useRef(false)

  // Points saved elsewhere (another tab, or a replaced submission) show up
  // here, unless the teacher is in the middle of typing.
  useEffect(() => {
    sent.current = stored
    if (document.activeElement !== inputRef.current) setText(stored)
  }, [stored])

  function commit(value) {
    const typed = value.trim()
    const next = typed === '' ? null : parsePoints(typed, latest.current.max)
    if (typed !== '' && next === null) {
      const message = `Not saved. Enter 0 to ${latest.current.max}, with at most 2 decimals.`
      if (mounted.current) { setError(message); setStatus('') }
      else alert(`${label}: ${message}`)
      return
    }
    const clean = next === null ? '' : String(next)
    if (mounted.current) { setError(''); setText(clean) }
    if (clean === sent.current) return
    sent.current = clean
    if (mounted.current) setStatus('saving')
    const save = latest.current.onSave
    queue.current = queue.current.then(() => save(next)).then(
      () => { if (mounted.current) setStatus('saved') },
      e => {
        sent.current = null   // so the same points can be sent again
        if (mounted.current) { setStatus(''); setError(`Not saved: ${e.message}`) }
        else alert(`${label}: the points were not saved (${e.message}).`)
      },
    )
  }

  useEffect(() => {
    mounted.current = true
    const warn = e => { if (latest.current.text.trim() !== (sent.current ?? latest.current.stored)) e.preventDefault() }
    window.addEventListener('beforeunload', warn)
    return () => {
      mounted.current = false
      window.removeEventListener('beforeunload', warn)
      if (latest.current.text.trim() !== (sent.current ?? latest.current.stored)) commit(latest.current.text)
    }
  }, [])

  function onKeyDown(e) {
    if (e.key !== 'Enter') return
    const boxes = [...document.querySelectorAll('[data-grade]')]
    const next = boxes[boxes.indexOf(e.target) + 1]
    if (next) next.focus()   // leaving this box saves it
    else e.target.blur()
  }

  const small = { padding: '0.25rem 0.625rem', fontSize: '0.8125rem' }
  return (
    <div className={styles.wrap}>
      <label className={styles.label}>
        Points
        <input
          ref={inputRef}
          data-grade=""
          inputMode="decimal"
          autoComplete="off"
          aria-label={`Points for ${label}`}
          aria-invalid={Boolean(error)}
          className={styles.input}
          value={text}
          placeholder={blank ? '0' : ''}
          onChange={e => { setText(e.target.value); setStatus(''); setError('') }}
          onBlur={() => commit(text)}
          onKeyDown={onKeyDown}
        />
        <span>of {max}</span>
      </label>
      <button className="btn-ghost" style={small} onClick={() => commit(String(max))}>Full</button>
      <button className="btn-ghost" style={small} onClick={() => commit('0')}>Zero</button>
      <span className={error ? styles.error : styles.status} role="status">
        {error || (status === 'saving' ? 'Saving…' : status === 'saved' ? 'Saved' : points === null && !outdated ? 'Needs grading' : blank ? 'No answer, counts as 0' : '')}
      </span>
      {outdated && points === null && !error && (
        <span className={styles.outdated}>
          You gave {outdated.points} of {outdated.max} before this question was changed to {max}. Please grade it again.
        </span>
      )}
    </div>
  )
}
