import { useEffect, useRef, useState } from 'react'

const SAVE_EVERY_MS = 2000
const RETRY_MS = 5000

// Copies a student's answers to the server while they work, so a dead or wiped
// device does not take them along. One request at a time, always with the
// latest answers, at most every couple of seconds. The copy in localStorage
// still covers the time without a connection.
//
// Returns { status: '' | 'saving' | 'saved' | 'retrying' | 'refused', error }.
export function useAutosave({ enabled, sessionId, studentName, studentKey, answers }) {
  const [state, setState] = useState({ status: '', error: '' })
  const answersRef = useRef(answers)
  const wakeRef = useRef(null)

  useEffect(() => {
    if (!enabled || !sessionId) return
    let timer = null, busy = false, stopped = false, savedAnswers = null

    async function save() {
      timer = null
      busy = true
      const sending = answersRef.current
      let wait = SAVE_EVERY_MS
      try {
        const res = await fetch(`/api/sessions/${sessionId}/draft`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ student_name: studentName, student_key: studentKey, answers: sending }),
        })
        if (stopped) return
        if (res.status === 403 || res.status === 409) {
          // Another device took over, or the exam is already handed in.
          const data = await res.json().catch(() => ({}))
          stopped = true
          setState({ status: 'refused', error: data.error || 'Your answers can no longer be saved from this device.' })
          return
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`)
        savedAnswers = sending
        if (answersRef.current === sending) setState({ status: 'saved', error: '' })
      } catch (_) {
        if (stopped) return
        wait = RETRY_MS
        setState({ status: 'retrying', error: '' })
      } finally {
        busy = false
      }
      schedule(wait)
    }

    function schedule(wait) {
      const current = answersRef.current
      // Nothing answered yet: also the moment before saved answers are
      // restored, when saving would replace them with nothing.
      if (stopped || busy || timer || current === savedAnswers || !Object.keys(current).length) return
      timer = setTimeout(save, wait)
    }

    wakeRef.current = () => {
      if (stopped || answersRef.current === savedAnswers || !Object.keys(answersRef.current).length) return
      setState(s => (s.status === 'retrying' ? s : { status: 'saving', error: '' }))
      schedule(SAVE_EVERY_MS)
    }
    wakeRef.current()
    return () => { stopped = true; clearTimeout(timer); wakeRef.current = null }
  }, [enabled, sessionId, studentName, studentKey])

  useEffect(() => {
    answersRef.current = answers
    wakeRef.current?.()
  }, [answers])

  return state
}
