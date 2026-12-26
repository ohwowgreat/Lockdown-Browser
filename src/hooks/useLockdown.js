import { useEffect, useRef, useState, useCallback } from 'react'
import { io } from 'socket.io-client'
import { limitPasteText } from '../../shared/pasteText.js'

// Settings shape:
//   navigation:  'off' | 'track' | 'block'
//   copy_paste:  'off' | 'track' | 'block'
//   log_keystrokes: boolean
const DEFAULT_SETTINGS = { navigation: 'track', copy_paste: 'track', log_keystrokes: false }

// How long a student may be "away" (tab hidden / window blurred / fullscreen
// exited) before it counts as a violation. A quick, accidental blur that returns
// within this window is forgiven; a deliberate exit that persists is recorded.
const GRACE_MS = 2500

// An exit that comes back inside the grace window is not a violation, but it
// is recorded as a brief exit so the teacher can see the pattern. Enough brief
// exits in a short span count as one violation, so tapping Esc or F11 over and
// over is not free.
const BRIEF_EXIT_WINDOW_MS = 60_000
const BRIEF_EXITS_PER_VIOLATION = 3

// Environment flags are observations, not violations: a browser window much
// smaller than the screen (something is probably beside it), more than one
// display, and so on. They go to the teacher as notes.
const SMALL_WINDOW_WIDTH_RATIO = 0.85
const SMALL_WINDOW_HEIGHT_RATIO = 0.6

// The blur event can be missed (some overlays take focus without one), so a
// slow heartbeat also checks document.hasFocus(). It only ever ends an
// episode it started itself, so a fullscreen exit is never cut short by it.
const FOCUS_HEARTBEAT_MS = 5000
const FOCUS_LOST_REASON = 'Exam window lost focus'

export function useLockdown({ sessionId, studentName, studentKey, enabled = true, settings = DEFAULT_SETTINGS }) {
  const s = { ...DEFAULT_SETTINGS, ...settings }

  const [violations, setViolations] = useState(0)
  const [isFullscreen, setIsFullscreen] = useState(false)
  const [warningMsg, setWarningMsg] = useState('')
  const [awayBlocked, setAwayBlocked] = useState(false)  // overlay when blocked + returned
  // Teacher-granted break. Mirrored to sessionStorage so a reload does not show
  // the questions while waiting for the server to confirm it.
  const [paused, setPaused] = useState(() => sessionStorage.getItem('paused') === '1')

  const violationsRef    = useRef(0)
  const socketRef        = useRef(null)
  const sessionIdRef     = useRef(sessionId)
  const studentNameRef   = useRef(studentName)
  const studentKeyRef    = useRef(studentKey)
  const keystrokeBuffer  = useRef([])
  const flushTimerRef    = useRef(null)
  const awayTimerRef     = useRef(null)   // pending grace timer for the current away-episode
  const awayReasonRef    = useRef('')
  const briefExitsRef    = useRef([])     // timestamps of recent brief exits
  const heartbeatAwayRef = useRef(false)  // heartbeat has an episode open
  const smallWindowRef   = useRef(false)  // currently flagged as small
  const blockNavRef      = useRef(s.navigation === 'block')
  const pausedRef        = useRef(paused) // synchronous gate for event handlers

  useEffect(() => { sessionIdRef.current = sessionId },   [sessionId])
  useEffect(() => { studentNameRef.current = studentName }, [studentName])
  useEffect(() => { studentKeyRef.current = studentKey }, [studentKey])
  useEffect(() => { blockNavRef.current = s.navigation === 'block' }, [s.navigation])

  const warn = useCallback((msg) => {
    setWarningMsg(msg)
    setTimeout(() => setWarningMsg(''), 3500)
  }, [])

  const recordViolation = useCallback((reason) => {
    violationsRef.current += 1
    const count = violationsRef.current
    setViolations(count)
    warn(`⚠️ Violation #${count}: ${reason}`)
    if (socketRef.current) socketRef.current.emit('violation', { reason })
  }, [warn])

  const recordEnv = useCallback((detail) => {
    if (socketRef.current) socketRef.current.emit('env', { detail })
  }, [])

  const recordBriefExit = useCallback((reason) => {
    if (socketRef.current) socketRef.current.emit('brief_exit', { reason })
    const now = Date.now()
    const recent = briefExitsRef.current.filter(t => now - t < BRIEF_EXIT_WINDOW_MS)
    recent.push(now)
    if (recent.length >= BRIEF_EXITS_PER_VIOLATION) {
      briefExitsRef.current = []
      recordViolation(`Left the exam ${recent.length} times in quick succession`)
      if (blockNavRef.current) setAwayBlocked(true)
    } else {
      briefExitsRef.current = recent
    }
  }, [recordViolation])

  // ── Away-episode tracking ──────────────────────────────────────────────────
  // goneAway starts a grace timer. If the student returns (cameBack) before it
  // fires, the episode is a brief exit: logged, and counted towards the burst
  // rule, but not a violation on its own. Multiple events for one action (blur
  // + visibilitychange + fullscreenchange) collapse into a single episode. Each
  // *completed* away-episode that outlasts the grace window counts once, so
  // deliberate repeat exits each add a violation while accidental flickers don't.
  const cameBack = useCallback(() => {
    if (!awayTimerRef.current) return
    clearTimeout(awayTimerRef.current)
    awayTimerRef.current = null
    recordBriefExit(awayReasonRef.current)
  }, [recordBriefExit])

  // Drops a pending episode without recording anything (a teacher-granted
  // break starting mid-episode should not count against the student).
  const cancelAway = useCallback(() => {
    if (!awayTimerRef.current) return
    clearTimeout(awayTimerRef.current)
    awayTimerRef.current = null
  }, [])

  const goneAway = useCallback((reason) => {
    if (pausedRef.current) return        // on a teacher-granted break — no violations
    if (awayTimerRef.current) return
    awayReasonRef.current = reason
    awayTimerRef.current = setTimeout(() => {
      awayTimerRef.current = null
      recordViolation(awayReasonRef.current)
      if (blockNavRef.current) setAwayBlocked(true)
    }, GRACE_MS)
  }, [recordViolation])

  useEffect(() => () => { if (awayTimerRef.current) clearTimeout(awayTimerRef.current) }, [])

  const recordNote = useCallback((action, details) => {
    if (socketRef.current) socketRef.current.emit('note', { action, ...details })
  }, [])

  const flushKeystrokes = useCallback(() => {
    if (!keystrokeBuffer.current.length) return
    if (socketRef.current) socketRef.current.emit('keystrokes', { keys: [...keystrokeBuffer.current] })
    keystrokeBuffer.current = []
  }, [])

  const requestFullscreen = useCallback(() => {
    const el = document.documentElement
    if (el.requestFullscreen)            el.requestFullscreen()
    else if (el.webkitRequestFullscreen) el.webkitRequestFullscreen()
  }, [])

  // ── Socket ────────────────────────────────────────────────────────────────
  useEffect(() => {
    if (!enabled || !sessionId) return
    // Identity travels in the handshake so it is bound before any event,
    // including ones buffered while offline, and re-sent on every reconnect.
    const socket = io({ auth: { role: 'student', session_id: sessionIdRef.current, student_name: studentNameRef.current, student_key: studentKeyRef.current } })
    socketRef.current = socket
    function applyPause(p) {
      if (p === pausedRef.current) return
      pausedRef.current = p
      setPaused(p)
      sessionStorage.setItem('paused', p ? '1' : '0')
      if (p) {
        // Starting a break: cancel any pending away-episode so the break
        // itself never counts, and let the student leave the page freely.
        cancelAway()
        setAwayBlocked(false)
      } else {
        // Break over: pull the student back into the exam.
        requestFullscreen()
      }
    }
    function onPauseState({ student_name, paused: p }) {
      if (student_name === studentNameRef.current) applyPause(p)
    }
    // The server's record, sent on every connect and after each violation.
    function onStudentState({ violations: n, paused: p }) {
      violationsRef.current = Math.max(violationsRef.current, n)
      setViolations(violationsRef.current)
      applyPause(p)
    }
    socket.on('pause_state', onPauseState)
    socket.on('student_state', onStudentState)
    return () => {
      flushKeystrokes()
      socket.off('pause_state', onPauseState)
      socket.off('student_state', onStudentState)
      // Not socket.disconnect(): that tells the server goodbye, and it drops
      // events that arrive in the same moment, such as the keystrokes above.
      socket.io.reconnection(false)
      socket.io.engine.close()
    }
  }, [enabled, sessionId, flushKeystrokes, cancelAway, requestFullscreen])

  useEffect(() => {
    if (!enabled || !s.log_keystrokes) return
    flushTimerRef.current = setInterval(flushKeystrokes, 15000)
    return () => clearInterval(flushTimerRef.current)
  }, [enabled, s.log_keystrokes, flushKeystrokes])

  // ── Fullscreen ────────────────────────────────────────────────────────────
  useEffect(() => { if (!enabled) return; requestFullscreen() }, [enabled, requestFullscreen])

  useEffect(() => {
    if (!enabled) return
    function onFsChange() {
      const fs = Boolean(document.fullscreenElement || document.webkitFullscreenElement)
      setIsFullscreen(fs)
      if (s.navigation === 'off') return
      if (fs) cameBack()
      else    goneAway('Exited fullscreen')
    }
    document.addEventListener('fullscreenchange',       onFsChange)
    document.addEventListener('webkitfullscreenchange', onFsChange)
    return () => {
      document.removeEventListener('fullscreenchange',       onFsChange)
      document.removeEventListener('webkitfullscreenchange', onFsChange)
    }
  }, [enabled, s.navigation, goneAway, cameBack])

  // ── Navigation — visibility change ────────────────────────────────────────
  useEffect(() => {
    if (!enabled || s.navigation === 'off') return
    function onVisibilityChange() {
      if (document.hidden) goneAway('Left the exam tab')
      else                 cameBack()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => document.removeEventListener('visibilitychange', onVisibilityChange)
  }, [enabled, s.navigation, goneAway, cameBack])

  // ── Navigation — window blur/focus (macOS fullscreen app switch, Tab to
  //    browser chrome). A blur that regains focus within the grace window is
  //    forgiven, which absorbs accidental Tab-key focus jumps. ───────────────
  useEffect(() => {
    if (!enabled || s.navigation === 'off') return
    function onBlur() {
      // Focus moving into a frame inside the exam (an attached PDF) blurs the
      // window, but the student has not left. Only count a blur that took
      // focus out of the page entirely.
      const el = document.activeElement
      if (el && el.tagName === 'IFRAME' && document.contains(el)) return
      goneAway('Switched to another window or app')
    }
    function onFocus() { cameBack() }
    window.addEventListener('blur',  onBlur)
    window.addEventListener('focus', onFocus)
    return () => {
      window.removeEventListener('blur',  onBlur)
      window.removeEventListener('focus', onFocus)
    }
  }, [enabled, s.navigation, goneAway, cameBack])

  // ── Navigation — prevent accidental page close/refresh ───────────────────
  useEffect(() => {
    if (!enabled || s.navigation === 'off') return
    function onBeforeUnload(e) { e.preventDefault(); e.returnValue = '' }
    window.addEventListener('beforeunload', onBeforeUnload)
    return () => window.removeEventListener('beforeunload', onBeforeUnload)
  }, [enabled, s.navigation])

  // ── Focus heartbeat ───────────────────────────────────────────────────────
  useEffect(() => {
    if (!enabled || s.navigation === 'off') return
    heartbeatAwayRef.current = false
    const t = setInterval(() => {
      if (pausedRef.current) return
      const focused = document.hasFocus()
      if (!focused && !heartbeatAwayRef.current) {
        heartbeatAwayRef.current = true
        goneAway(FOCUS_LOST_REASON)   // no-op if another episode is already open
      } else if (focused && heartbeatAwayRef.current) {
        heartbeatAwayRef.current = false
        if (awayTimerRef.current && awayReasonRef.current === FOCUS_LOST_REASON) cameBack()
      }
    }, FOCUS_HEARTBEAT_MS)
    return () => clearInterval(t)
  }, [enabled, s.navigation, goneAway, cameBack])

  // ── Environment flags ─────────────────────────────────────────────────────
  useEffect(() => {
    if (!enabled) return
    function checkWindowSize() {
      const sw = window.screen?.width || 0, sh = window.screen?.height || 0
      if (!sw || !sh) return
      const w = window.innerWidth, h = window.innerHeight
      const small = w < sw * SMALL_WINDOW_WIDTH_RATIO || h < sh * SMALL_WINDOW_HEIGHT_RATIO
      if (small && !smallWindowRef.current) recordEnv(`Exam window is ${w}×${h} on a ${sw}×${sh} screen`)
      smallWindowRef.current = small
    }
    // Give the initial fullscreen request a moment before judging the size.
    const initial = setTimeout(() => {
      if (window.screen?.isExtended) recordEnv('More than one display connected')
      checkWindowSize()
    }, 1500)
    let debounce = null
    function onResize() {
      clearTimeout(debounce)
      debounce = setTimeout(checkWindowSize, 500)
    }
    window.addEventListener('resize', onResize)
    return () => {
      clearTimeout(initial)
      clearTimeout(debounce)
      window.removeEventListener('resize', onResize)
    }
  }, [enabled, recordEnv])

  // ── Copy / paste ──────────────────────────────────────────────────────────
  useEffect(() => {
    if (!enabled || s.copy_paste === 'off') return
    function onCopy(e) {
      if (s.copy_paste === 'block') { e.preventDefault(); warn('Copying is not allowed during this exam') }
      recordNote('copied text')  // always track regardless of block/track
    }
    function onPaste(e) {
      if (s.copy_paste === 'block') {
        e.preventDefault()
        warn('Pasting is not allowed during this exam')
      }
      const questionId = e.target.dataset?.answerQuestionId
      if (questionId === undefined || pausedRef.current) {
        recordNote('pasted text')
        return
      }
      recordNote('pasted text', {
        question_id: questionId,
        paste_text: limitPasteText(e.clipboardData?.getData('text/plain')),
        blocked: e.defaultPrevented,
      })
    }
    document.addEventListener('copy',  onCopy)
    document.addEventListener('paste', onPaste)
    return () => { document.removeEventListener('copy', onCopy); document.removeEventListener('paste', onPaste) }
  }, [enabled, s.copy_paste, recordNote, warn])

  // ── Keystroke logging ─────────────────────────────────────────────────────
  useEffect(() => {
    if (!enabled || !s.log_keystrokes) return
    function onKeyDown(e) {
      if (['Control', 'Meta', 'Alt', 'Shift'].includes(e.key)) return
      keystrokeBuffer.current.push({ key: e.key, ctrl: e.ctrlKey || e.metaKey, alt: e.altKey, at: Date.now() })
    }
    document.addEventListener('keydown', onKeyDown, { capture: true })
    return () => document.removeEventListener('keydown', onKeyDown, { capture: true })
  }, [enabled, s.log_keystrokes])

  // ── Block keyboard shortcuts (always on) ─────────────────────────────────
  useEffect(() => {
    if (!enabled) return
    function onKeyDown(e) {
      const ctrl = e.ctrlKey || e.metaKey
      const blocked = [
        ctrl && ['t', 'n', 'w', 'r', 'l'].includes(e.key.toLowerCase()),
        ctrl && e.key === 'Tab',
        ctrl && e.shiftKey && ['i', 'j', 'c'].includes(e.key.toLowerCase()),
        e.key === 'F12', e.key === 'F5',
        e.altKey && e.key === 'Tab',
      ].some(Boolean)
      if (blocked) { e.preventDefault(); e.stopPropagation(); warn('That shortcut is disabled during the exam') }
    }
    document.addEventListener('keydown', onKeyDown, { capture: true })
    return () => document.removeEventListener('keydown', onKeyDown, { capture: true })
  }, [enabled])

  // ── Block right-click (always on) ────────────────────────────────────────
  useEffect(() => {
    if (!enabled) return
    function onContextMenu(e) { e.preventDefault() }
    document.addEventListener('contextmenu', onContextMenu)
    return () => document.removeEventListener('contextmenu', onContextMenu)
  }, [enabled])

  return { violations, isFullscreen, warningMsg, awayBlocked, setAwayBlocked, paused, requestFullscreen, recordNote }
}
