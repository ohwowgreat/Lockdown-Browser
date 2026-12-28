import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import QRCode from 'qrcode'
import { useAuth } from '../context/AuthContext'
import { useExamMonitor } from '../hooks/useExamMonitor'
import { Icon } from '../components/Icon'
import SubmissionDetail from '../components/SubmissionDetail'
import { gradeAnswer, scoreSubmission } from '../../shared/grading'
import PasteText from '../components/PasteText'
import styles from './TeacherDashboard.module.css'

const TABS = [
  { key: 'overview', label: 'Overview' },
  { key: 'live', label: 'Live' },
  { key: 'submissions', label: 'Submissions' },
  { key: 'sittings', label: 'Sittings' },
  { key: 'settings', label: 'Settings' },
]
const MAX_QUESTION_COLUMNS = 6

const letter = i => String.fromCharCode(65 + i)
const wordCount = text => String(text || '').trim().split(/\s+/).filter(Boolean).length
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`
const clock = ms => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
const when = ms => new Date(ms).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
// Stored submissions carry unix seconds; live ones carry milliseconds.
const submittedMs = sub => (sub.submitted_at > 1e12 ? sub.submitted_at : sub.submitted_at * 1000)
const joinUrl = code => `${window.location.origin}/student?code=${code}`

function attachmentCount(exam) {
  return exam.questions.reduce((n, q) => n + (q.image ? 1 : 0) + (q.pdf ? 1 : 0), 0)
}

// Moves focus between the items of a menu or tab strip with the given keys.
function moveFocus(e, selector, [prev, next]) {
  const items = [...e.currentTarget.querySelectorAll(selector)].filter(el => el.offsetParent)
  const i = items.indexOf(document.activeElement)
  const to = { [prev]: i - 1, [next]: i + 1, Home: 0, End: items.length - 1 }[e.key]
  if (to === undefined || i === -1) return null
  e.preventDefault()
  const item = items[(to + items.length) % items.length]
  item.focus()
  return item
}

export default function TeacherDashboard() {
  const nav = useNavigate()
  const { id: selectedId } = useParams()
  const [params, setParams] = useSearchParams()
  const { teacher, logout, authHeaders } = useAuth()

  const [exams, setExams] = useState(null)   // null while loading
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState('all')
  const [showArchived, setShowArchived] = useState(false)
  const [live, setLive] = useState({})       // exam id -> counts from the open detail
  // On narrow screens the exam list opens over the page from a button.
  const [listOpen, setListOpen] = useState(false)
  const listRef = useRef(null)
  const switcher = useRef(null)
  useEffect(() => {
    if (!listOpen) return
    listRef.current?.querySelector('button')?.focus()
    // Turning a tablet can make room for both, and then nothing is covered.
    const wide = window.matchMedia('(min-width: 901px)')
    const close = () => setListOpen(false)
    wide.addEventListener('change', close)
    return () => wide.removeEventListener('change', close)
  }, [listOpen])
  useEffect(() => { setListOpen(false) }, [selectedId])
  const closeList = () => { setListOpen(false); setTimeout(() => switcher.current?.focus(), 0) }

  const refreshExams = useCallback(() => (
    fetch('/api/exams', { headers: authHeaders() })
      .then(r => (r.ok ? r.json() : []))
      .then(list => { setExams(list); return list })
  ), [])
  useEffect(() => { refreshExams() }, [refreshExams])

  const tab = TABS.some(t => t.key === params.get('tab')) ? params.get('tab') : 'overview'
  const rawSession = params.get('session')
  const sessionParam = rawSession && rawSession !== 'null' ? rawSession : null
  const setParam = useCallback(changes => {
    setParams(prev => {
      const p = new URLSearchParams(prev)
      for (const [k, v] of Object.entries(changes)) (v == null ? p.delete(k) : p.set(k, v))
      return p
    }, { replace: true })
  }, [setParams])

  const selected = exams?.find(e => e.id === selectedId) || null

  // Nothing selected: land on the first exam. A stale id (deleted): go home.
  useEffect(() => {
    if (!exams) return
    if (!selectedId) {
      const first = exams.find(e => !e.is_archived) || exams[0]
      if (first) nav(`/teacher/exam/${first.id}`, { replace: true })
    } else if (!selected) {
      nav('/teacher', { replace: true })
    }
  }, [exams, selectedId, selected, nav])

  // Keep the list in step with the archive toggle when the selection changes.
  useEffect(() => { if (selected?.is_archived) setShowArchived(true) }, [selected])

  const onLive = useCallback((id, counts) => setLive(l => ({ ...l, [id]: counts })), [])

  const pool = useMemo(() => (exams || []).filter(e => !!e.is_archived === showArchived), [exams, showArchived])
  const archivedCount = (exams || []).filter(e => e.is_archived).length
  const visible = useMemo(() => pool.filter(e => {
    if (filter === 'open' && !e.is_active) return false
    if (filter === 'closed' && e.is_active) return false
    const q = search.trim().toLowerCase()
    return !q || e.title.toLowerCase().includes(q) || e.code.toLowerCase().includes(q)
  }), [pool, filter, search])
  const counts = {
    all: pool.length,
    open: pool.filter(e => e.is_active).length,
    closed: pool.filter(e => !e.is_active).length,
  }

  function rowSummary(e) {
    const s = { ...(e.summary || {}), ...(live[e.id] || {}) }
    if (e.is_active) {
      const bits = [`${s.joined || 0} in`, `${s.submitted || 0} submitted`]
      if (s.violators) bits.push(`${plural(s.violators, 'student')} with violations`)
      return bits.join(' · ')
    }
    return `${s.submitted || 0} submitted · ${plural(s.sittings || 1, 'sitting')}`
  }

  return (
    <div className={styles.split}>
      <aside
        ref={listRef}
        className={`${styles.list} ${listOpen || (exams && !selected) ? styles.listOpen : ''}`}
        aria-label="Exams"
        onKeyDown={e => { if (listOpen && e.key === 'Escape') closeList() }}
      >
        <div className={styles.listHead}>
          <Link className={styles.logo} to="/">Exam<span>Lock</span></Link>
          {listOpen && <button className={`${styles.iconBtn} ${styles.narrowOnly}`} aria-label="Close exam list" onClick={closeList}><Icon.close /></button>}
        </div>
        <div className={styles.listTools}>
          <button className="btn-ghost" onClick={() => nav('/teacher/exam/new')}><Icon.plus /> New Exam</button>
          <label className={styles.search}>
            <Icon.search />
            <input
              type="search"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search exams"
              aria-label="Search exams"
            />
          </label>
          <Segments
            label="Which exams"
            value={filter}
            onChange={setFilter}
            options={[['all', 'All', counts.all], ['open', 'Open', counts.open], ['closed', 'Closed', counts.closed]]}
          />
        </div>

        <div className={styles.rows}>
          {exams === null && <p className={styles.listEmpty}>Loading...</p>}
          {exams !== null && visible.length === 0 && (
            <p className={styles.listEmpty}>
              {pool.length === 0 ? (showArchived ? 'No archived exams.' : 'No exams yet.') : 'No exams match.'}
            </p>
          )}
          {visible.map(e => (
            <Link
              key={e.id}
              to={`/teacher/exam/${e.id}`}
              className={`${styles.row} ${e.id === selectedId ? styles.rowActive : ''}`}
              onClick={() => setListOpen(false)}
              aria-current={e.id === selectedId ? 'true' : undefined}
            >
              <span className={styles.rowTitle}>{e.title}</span>
              <span className={styles.rowMeta}>
                {e.code}
                {e.is_active ? <span className={`${styles.status} ${styles.status_open}`}>Open</span> : <span>Closed</span>}
              </span>
              <span className={styles.rowMeta}>{rowSummary(e)}</span>
            </Link>
          ))}
        </div>

        <div className={styles.listFoot}>
          {showArchived
            ? <button className={styles.linkBtn} onClick={() => setShowArchived(false)}>Back to current exams</button>
            : archivedCount > 0 && <span>{plural(archivedCount, 'archived exam')} <button className={styles.linkBtn} onClick={() => setShowArchived(true)}>Show</button></span>}
          <Link className={styles.changelog} to="/changelog">Changelog</Link>
          <div className={styles.account}>
            <span>{teacher?.name}</span>
            <button className={styles.linkBtn} onClick={() => { logout(); nav('/') }}>Log out</button>
          </div>
        </div>
      </aside>

      <section className={styles.detail} inert={listOpen}>
        {exams !== null && exams.length === 0 && (
          <div className={`card ${styles.emptyCard}`}>
            <p>Create an exam to get a join code for your class.</p>
            <button className="btn-primary" onClick={() => nav('/teacher/exam/new')}>Create Exam</button>
          </div>
        )}
        {selected && (
          <ExamDetail
            key={selected.id}
            exam={selected}
            tab={tab}
            sessionParam={sessionParam}
            setParam={setParam}
            refreshExams={refreshExams}
            onLive={onLive}
            switcher={switcher}
            onSwitch={() => setListOpen(true)}
          />
        )}
      </section>
    </div>
  )
}

// One choice out of a few, each with its count.
function Segments({ label, value, onChange, options, className = '' }) {
  return (
    <div className={`${styles.segments} ${className}`} role="group" aria-label={label}>
      {options.map(([key, text, count]) => (
        <button key={key} className={styles.segment} aria-pressed={value === key} onClick={() => onChange(key)}>
          {text} <span>{count}</span>
        </button>
      ))}
    </div>
  )
}

function ExamDetail({ exam, tab, sessionParam, setParam, refreshExams, onLive, switcher, onSwitch }) {
  const nav = useNavigate()
  const { authHeaders } = useAuth()
  const mon = useExamMonitor({ exam, sessionParam })
  const [menuOpen, setMenuOpen] = useState(false)
  const menuButton = useRef(null)
  const menuRef = useRef(null)
  const [qrOpen, setQrOpen] = useState(false)
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    if (!notice) return
    // Long messages explain a consequence, so they stay long enough to read.
    const t = setTimeout(() => setNotice(''), Math.max(4000, notice.length * 90))
    return () => clearTimeout(t)
  }, [notice])

  useEffect(() => { if (menuOpen) [...menuRef.current.querySelectorAll('button')].find(b => b.offsetParent)?.focus() }, [menuOpen])
  function onMenuKey(e) {
    if (e.key === 'Escape' || e.key === 'Tab') {
      if (e.key === 'Escape') e.preventDefault()
      setMenuOpen(false)
      menuButton.current?.focus()
    } else moveFocus(e, 'button:not(:disabled)', ['ArrowUp', 'ArrowDown'])
  }

  // Feed live counts to the list row while the current sitting is showing.
  useEffect(() => {
    if (!mon.isCurrentSitting) return
    onLive(exam.id, {
      joined: mon.students.length,
      submitted: mon.submissions.length,
      violators: mon.students.filter(s => s.violations > 0).length,
    })
  }, [exam.id, mon.isCurrentSitting, mon.students, mon.submissions, onLive])

  async function call(method, path, body) {
    setBusy(true)
    try {
      const res = await fetch(path, {
        method,
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: body ? JSON.stringify(body) : undefined,
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`)
      return data
    } catch (e) {
      setNotice(e.message)
      return null
    } finally {
      setBusy(false)
    }
  }

  async function toggleActive() {
    const data = await call('PATCH', `/api/exams/${exam.id}/active`, { is_active: !exam.is_active })
    if (!data) return
    setParam({ session: null })
    await refreshExams()
    setNotice(exam.is_active ? 'Exam closed. No one else can join. Work handed in more than 2 minutes from now is marked late.' : 'Exam open. Students can join with the code.')
  }
  async function copyText(text, what) {
    try { await navigator.clipboard.writeText(text); setNotice(`${what} copied`) } catch { setNotice('Could not copy') }
  }
  async function duplicate() {
    setMenuOpen(false)
    const d = await call('POST', `/api/exams/${exam.id}/duplicate`)
    if (!d) return
    await refreshExams()
    nav(`/teacher/exam/${d.id}`)
  }
  async function newCode() {
    setMenuOpen(false)
    const d = await call('POST', `/api/exams/${exam.id}/code`)
    if (!d) return
    await refreshExams()
    setNotice(`New join code: ${d.code}`)
  }
  async function setArchived(is_archived) {
    setMenuOpen(false)
    const d = await call('PATCH', `/api/exams/${exam.id}/archive`, { is_archived })
    if (!d) return
    await refreshExams()
    setNotice(is_archived ? 'Exam archived' : 'Exam restored')
  }
  async function remove() {
    setMenuOpen(false)
    if (!confirm(`Delete "${exam.title}" and all of its results? This cannot be undone.`)) return
    const d = await call('DELETE', `/api/exams/${exam.id}`)
    if (!d) return
    await refreshExams()
    nav('/teacher')
  }

  const setTab = key => setParam({ tab: key === 'overview' ? null : key })
  const inProgress = mon.students.filter(s => !s.submitted).length
  const tabCount = { live: exam.is_active && mon.isCurrentSitting ? inProgress : null, submissions: mon.submissions.length, sittings: mon.sessions.length }
  const currentSittingNo = mon.sessions.length ? mon.sessions.length - mon.sessions.findIndex(s => s.id === mon.sid) : null

  return (
    <div className={styles.detailInner}>
      <div role="status" className={styles.noticeSlot}>{notice && <div className={styles.notice}>{notice}</div>}</div>

      <div className={styles.detailHead}>
        <div className={styles.titleRow}>
          <h1>{exam.title}</h1>
          <button ref={switcher} className={`${styles.switcher} ${styles.narrowOnly}`} aria-label="Switch exam" onClick={onSwitch}><Icon.chevron size={18} /></button>
        </div>

        <div className={styles.titleStatus}>
          {exam.is_archived
            ? <span className={styles.status}>Archived</span>
            : exam.is_active
              ? <span className={`${styles.status} ${styles.status_open}`}><span>Open{mon.sessions.length > 1 && currentSittingNo && mon.isCurrentSitting ? <span className={styles.wideOnly}>, sitting {currentSittingNo}</span> : null}</span></span>
              : <span className={styles.status}>Closed</span>}
          {!mon.isCurrentSitting && <span className={styles.status}>Past sitting</span>}
        </div>

        <div className={styles.codeRow}>
          <span className={styles.codeLabel}>Join code</span>
          <span className={styles.codeChip}>{exam.code}</span>
          <button className={styles.iconBtn} aria-label="Copy join code" title="Copy join code" onClick={() => copyText(exam.code, 'Code')}><Icon.copy /></button>
          <button className={styles.iconBtn} aria-label="Show QR code for students" title="Show QR code" onClick={() => setQrOpen(true)}><Icon.qr /></button>
        </div>

        <div className={`${styles.detailActions} ${exam.is_active && !exam.is_archived ? '' : styles.detailActionsRow}`}>
          <button className={`btn-ghost ${styles.wideOnly}`} onClick={() => nav(`/teacher/exam/${exam.id}/preview`)}>Preview</button>
          <button className={`btn-ghost ${styles.wideOnly}`} onClick={() => nav(`/teacher/exam/${exam.id}/edit`)}>Edit</button>
          {exam.is_archived
            ? <button className="btn-ghost" onClick={() => setArchived(false)} disabled={busy}>Unarchive</button>
            : exam.is_active
              ? <button className={`btn-ghost ${styles.wideOnly}`} onClick={toggleActive} disabled={busy}>Close Exam</button>
              : <button className="btn-primary" onClick={toggleActive} disabled={busy}>Open Exam</button>}
          <div className={styles.menuWrap}>
            <button ref={menuButton} className={styles.iconBtn} aria-label="More actions" aria-haspopup="menu" aria-expanded={menuOpen} onClick={() => setMenuOpen(o => !o)}><Icon.more /></button>
            {menuOpen && (
              <>
                <div className={styles.menuBackdrop} onClick={() => setMenuOpen(false)} />
                <div ref={menuRef} className={styles.menu} role="menu" aria-label="More actions" onKeyDown={onMenuKey}>
                  <button role="menuitem" className={styles.narrowOnly} onClick={() => nav(`/teacher/exam/${exam.id}/preview`)}><Icon.file />Preview</button>
                  <button role="menuitem" className={styles.narrowOnly} onClick={() => nav(`/teacher/exam/${exam.id}/edit`)}><Icon.edit />Edit</button>
                  {Boolean(exam.is_active) && !exam.is_archived && <button role="menuitem" className={styles.narrowOnly} onClick={() => { setMenuOpen(false); toggleActive() }}><Icon.block />Close Exam</button>}
                  <div className={`${styles.menuRule} ${styles.narrowOnly}`} />
                  <button role="menuitem" onClick={duplicate}><Icon.copy />Duplicate exam</button>
                  <button role="menuitem" onClick={() => { setMenuOpen(false); mon.exportCsv() }} disabled={!mon.submissions.length}><Icon.download />Export CSV</button>
                  <button role="menuitem" onClick={newCode}><Icon.refresh />New join code</button>
                  {exam.is_archived
                    ? <button role="menuitem" onClick={() => setArchived(false)}><Icon.archive />Unarchive</button>
                    : <button role="menuitem" onClick={() => setArchived(true)}><Icon.archive />Archive</button>}
                  <div className={styles.menuRule} />
                  <button role="menuitem" className={styles.menuDanger} onClick={remove}><Icon.trash />Delete</button>
                </div>
              </>
            )}
          </div>
        </div>
      </div>

      <div className={styles.tabs} role="tablist" aria-label="Exam sections" onKeyDown={e => { const next = moveFocus(e, '[role="tab"]', ['ArrowLeft', 'ArrowRight']); if (next) next.click() }}>
        {TABS.map(t => (
          <button
            key={t.key}
            role="tab"
            id={`tab-${t.key}`}
            aria-controls="exam-panel"
            tabIndex={tab === t.key ? 0 : -1}
            aria-selected={tab === t.key}
            className={`${styles.tab} ${tab === t.key ? styles.tabActive : ''}`}
            onClick={() => setTab(t.key)}
          >
            {t.label}
            {t.key === 'live' && Boolean(exam.is_active) && mon.isCurrentSitting && <span className={`${styles.status} ${styles.status_open} ${styles.wideOnly}`}>{tabCount.live}</span>}
            {t.key === 'submissions' && tabCount.submissions > 0 && <span className={styles.tabCount}>{tabCount.submissions}</span>}
            {t.key === 'sittings' && mon.sessions.length > 1 && <span className={styles.tabCount}>{tabCount.sittings}</span>}
          </button>
        ))}
      </div>

      <div role="tabpanel" id="exam-panel" aria-labelledby={`tab-${tab}`} className={styles.panel}>
        {tab === 'overview' && <OverviewPanel exam={exam} mon={mon} onQr={() => setQrOpen(true)} onCopy={copyText} onPreview={() => nav(`/teacher/exam/${exam.id}/preview`)} setTab={setTab} currentSittingNo={currentSittingNo} />}
        {tab === 'live' && <LivePanel exam={exam} mon={mon} setParam={setParam} />}
        {tab === 'submissions' && <SubmissionsPanel exam={exam} mon={mon} setParam={setParam} setTab={setTab} />}
        {tab === 'sittings' && <SittingsPanel mon={mon} setParam={setParam} />}
        {tab === 'settings' && <SettingsPanel exam={exam} busy={busy} onEdit={() => nav(`/teacher/exam/${exam.id}/edit`)} onNewCode={newCode} onDuplicate={duplicate} onArchive={setArchived} onDelete={remove} />}
      </div>

      {qrOpen && <QrDialog exam={exam} onClose={() => setQrOpen(false)} />}
    </div>
  )
}

function Tile({ value, label, tone }) {
  return (
    <div className={`${styles.tile} ${tone ? styles[`tile_${tone}`] : ''}`}>
      <span className={styles.tileValue}>{value}</span>
      <span className={styles.tileLabel}>{label}</span>
    </div>
  )
}

// The average over finished results only. While none is finished, the multiple
// choice part is what there is to show.
function averageScore(exam, submissions) {
  const average = (questions, subs) => {
    const sum = subs.map(s => scoreSubmission(questions, s)).reduce((t, s) => ({ points: t.points + s.points, max: t.max + s.max }), { points: 0, max: 0 })
    return sum.max ? `${Math.round((sum.points / sum.max) * 100)}%` : 'n/a'
  }
  const graded = submissions.filter(s => !scoreSubmission(exam.questions, s).ungraded)
  if (submissions.length && !graded.length) {
    return { value: average(exam.questions.filter(q => q.type === 'multiple_choice'), submissions), label: 'Average multiple choice' }
  }
  return {
    value: average(exam.questions, graded),
    label: graded.length < submissions.length ? `Average score (${graded.length} graded)` : 'Average score',
  }
}

const toGrade = (exam, submissions) => submissions.filter(s => scoreSubmission(exam.questions, s).ungraded).length

function SittingPicker({ mon, setParam }) {
  if (mon.sessions.length < 2) return null
  return (
    <select
      aria-label="Sitting"
      className={styles.sittingPicker}
      value={mon.sid || ''}
      onChange={e => setParam({ session: e.target.value === (mon.sessions.find(s => s.is_current)?.id) ? null : e.target.value })}
    >
      {mon.sessions.map((s, i) => (
        <option key={s.id} value={s.id}>
          Sitting {mon.sessions.length - i} · {when(s.started_at)} · {plural(s.submission_count, 'submission')}{s.is_current ? ' · current' : ''}
        </option>
      ))}
    </select>
  )
}

function OverviewPanel({ exam, mon, onQr, onCopy, onPreview, setTab, currentSittingNo }) {
  const byType = exam.questions.reduce((m, q) => ({ ...m, [q.type]: (m[q.type] || 0) + 1 }), {})
  const typeLabel = { multiple_choice: 'multiple choice', short_answer: 'short answer', essay: 'essay', drawing: 'drawing' }
  const calculators = exam.questions.filter(q => q.calculator && q.calculator !== 'none').length
  const violators = mon.students.filter(x => x.violations > 0).length
  const flags = mon.students.reduce((n, x) => n + (x.envFlags || 0), 0)
  const sitting = mon.sessions.find(x => x.id === mon.sid)
  const ungraded = toGrade(exam, mon.submissions)
  return (
    <div className={styles.stack}>
      <div className={styles.twoCol}>
        <section className={`card ${styles.joinCard}`}>
          <p className={styles.cardLabel}>Students join with</p>
          <div className={styles.joinCode}>{exam.code}</div>
          <p className={styles.joinUrl}>{joinUrl(exam.code)}</p>
          <div className={styles.rowGap}>
            <button className="btn-primary" onClick={onQr}>Show QR code</button>
            <button className="btn-ghost" onClick={() => onCopy(joinUrl(exam.code), 'Join link')}>Copy link</button>
          </div>
          {!exam.is_active && <p className={styles.hint}>The exam is closed. Students can join once you open it.</p>}
        </section>

        <section className="card">
          <p className={styles.cardLabel}>{mon.isCurrentSitting ? 'This sitting' : 'Selected sitting'}</p>
          <div className={styles.tiles}>
            <Tile value={mon.students.length} label="Students in" />
            <Tile value={mon.submissions.length} label="Submitted" />
            <Tile {...averageScore(exam, mon.submissions)} />
            {ungraded > 0 && <Tile value={ungraded} label="Still to grade" />}
            <Tile value={violators} label="With violations" tone={violators ? 'warn' : ''} />
            <Tile value={flags} label="Environment flags" tone={flags ? 'warn' : ''} />
          </div>
          <p className={styles.hint}>
            {sitting
              ? `Sitting ${currentSittingNo} of ${mon.sessions.length} · started ${when(sitting.started_at)}${sitting.ended_at ? ` · ended ${clock(sitting.ended_at)}` : ''}`
              : 'No sitting yet.'}
            {' '}<button className={styles.linkBtn} onClick={() => setTab('live')}>Watch live</button>
          </p>
        </section>
      </div>

      <section className="card">
        <p className={styles.cardLabel}>Questions</p>
        <p className={styles.bodyText}>
          {plural(exam.questions.length, 'question')}: {Object.entries(byType).map(([t, n]) => `${n} ${typeLabel[t] || t}`).join(', ')}.
          {attachmentCount(exam) ? ` ${plural(attachmentCount(exam), 'attachment')}.` : ''}
          {calculators ? ` Calculator on ${plural(calculators, 'question')}.` : ''}
          {exam.time_limit > 0 ? ` ${exam.time_limit} minutes.` : ' No time limit.'}
        </p>
        <button className="btn-ghost" onClick={onPreview}>Preview as a student</button>
      </section>
    </div>
  )
}

// What a student is doing right now: a key for the colour, and the word.
function liveStatus(s) {
  if (s.submitted) return ['sent', 'Submitted']
  if (!s.connected) return ['off', 'Disconnected']
  if (s.paused) return ['rest', 'On break']
  return ['busy', 'In progress']
}

// 0 lost their connection, 1 has something to check, 2 needs nothing.
function urgency(s) {
  if (s.submitted) return 2
  if (!s.connected) return 0
  return s.violations || s.envFlags || s.notes ? 1 : 2
}

function liveNote(s, lostAt) {
  const off = !s.submitted && !s.connected
  return [
    off && s.released && 'May rejoin from any device',
    off && !s.released && lostAt && `Lost connection at ${clock(lostAt)}`,
    off && s.paused && 'on break',
    s.violations > 0 && plural(s.violations, 'violation'),
    s.briefExits > 0 && plural(s.briefExits, 'brief exit'),
    s.envFlags > 0 && plural(s.envFlags, 'environment flag'),
    s.notes > 0 && `${s.notes} copy/paste`,
  ].filter(Boolean).join(', ')
}

const LIVE_FILTERS = {
  all: () => true,
  look: s => urgency(s) < 2,
  busy: s => liveStatus(s)[0] === 'busy',
  rest: s => !s.submitted && s.paused,
  sent: s => s.submitted,
}

function LivePanel({ exam, mon, setParam }) {
  const [filter, setFilter] = useState('all')
  // Students who need a look come first. While the teacher is pointing at the
  // list the order is held, so a row never moves out from under a click.
  const [held, setHeld] = useState(null)
  const rank = s => held?.get(s.name) ?? urgency(s)
  const hold = () => setHeld(h => h || new Map(mon.students.map(s => [s.name, urgency(s)])))
  const letGo = e => { if (!e.currentTarget.querySelector(':focus-visible')) setHeld(null) }

  const lostAt = useMemo(() => Object.fromEntries(mon.events.filter(e => e.type === 'disconnected').map(e => [e.student_name, e.at])), [mon.events])
  const sentAt = useMemo(() => Object.fromEntries(mon.submissions.map(s => [s.student_name, submittedMs(s)])), [mon.submissions])

  async function act(action, name, question) {
    if (!confirm(question)) return
    const error = await mon.studentAction(action, name)
    if (error) alert(`That did not work: ${error}`)
  }

  const shown = mon.students
    .filter(s => (filter === 'look' ? rank(s) < 2 : LIVE_FILTERS[filter](s)))
    .sort((a, b) => rank(a) - rank(b))
  const flagged = shown.filter(s => rank(s) < 2)
  const others = shown.filter(s => rank(s) === 2)
  const count = key => mon.students.filter(LIVE_FILTERS[key]).length

  function row(s) {
    const [kind, word] = liveStatus(s)
    const note = liveNote(s, lostAt[s.name])
    const off = kind === 'off'
    const time = s.submitted ? sentAt[s.name] : s.savedAt
    return (
      <li key={s.name} className={`${styles.studentRow} ${urgency(s) < 2 ? styles.studentFlagged : ''}`}>
        <span className={styles.studentName}>
          {s.name}
          {s.ip && <span className={styles.studentIp}>{s.ip}</span>}
        </span>
        <span className={`${styles.status} ${styles[`status_${kind}`]}`}>{word}</span>
        <span className={styles.studentSaved}>{time ? <><span className="sr-only">{s.submitted ? 'handed in at ' : 'answers saved at '}</span>{clock(time)}</> : null}</span>
        <div className={styles.studentMore}>
          {note && <span className={`${styles.studentNote} ${off ? styles.studentNoteOff : ''}`}>{note}</span>}
          {!s.submitted && mon.isCurrentSitting && (
            <button className={urgency(s) < 2 || s.paused ? 'btn-ghost' : styles.quietBtn} aria-label={`${s.paused ? 'Resume' : 'Pause'} ${s.name}`} onClick={() => mon.togglePause(s.name, !s.paused)}>
              {s.paused ? 'Resume' : 'Pause'}
            </button>
          )}
          {off && <span className={styles.studentRescue}>
            {s.savedAt && (
              <button className="btn-primary" onClick={() => act('hand-in', s.name, `Hand in the answers ${s.name} had saved at ${clock(s.savedAt)}?\n\nIf they reconnect and submit themselves, their own submission replaces it.`)}>Hand in saved answers</button>
            )}
            {!s.released && Boolean(exam.is_active) && mon.isCurrentSitting && (
              <button className="btn-ghost" onClick={() => act('release', s.name, `Let ${s.name} continue on another device?\n\nThe next device to join as “${s.name}” gets their saved answers and remaining time.`)}>Allow new device</button>
            )}
          </span>}
        </div>
      </li>
    )
  }

  return (
    <div className={styles.liveGrid}>
      <section aria-label="Students" className={styles.students}>
        {(mon.students.length > 0 || mon.sessions.length > 1) && (
          <div className={styles.liveTools}>
            {mon.students.length > 0 && (
              <Segments
                className={filter === 'all' ? styles.wideOnly : ''}
                label="Which students"
                value={filter}
                onChange={setFilter}
                options={[['all', 'Everyone', mon.students.length], ['look', 'Needs a look', count('look')], ['busy', 'In progress', count('busy')], ['rest', 'Break', count('rest')], ['sent', 'Submitted', count('sent')]]}
              />
            )}
            <SittingPicker mon={mon} setParam={setParam} />
          </div>
        )}
        {mon.students.length === 0 ? (
          <div className={styles.waiting}>
            <p>Waiting for students to join...</p>
            <p>They go to <strong>{window.location.origin}/student</strong> and enter code <strong>{exam.code}</strong></p>
          </div>
        ) : (
          <div className={styles.studentList} onPointerEnter={hold} onPointerLeave={letGo} onFocus={e => { if (e.target.matches(':focus-visible')) hold() }} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget) && !e.currentTarget.matches(':hover')) setHeld(null) }}>
            <div className={styles.columns} aria-hidden="true"><span>Student</span><span>Status</span><span>Saved</span></div>
            {flagged.length > 0 && <><h2 className={styles.groupTitle}>Needs a look</h2><ul>{flagged.map(row)}</ul></>}
            {others.length > 0 && <>{flagged.length > 0 && <h2 className={styles.groupTitle}>Everyone else</h2>}<ul>{others.map(row)}</ul></>}
            {shown.length === 0 && <p className={styles.empty}>No students here right now.</p>}
          </div>
        )}
      </section>

      {/* With keystroke logging on, reading every line out would never stop. */}
      <section className={styles.activity}>
        <h2>Activity</h2>
        <div className={styles.logBox} role="log" aria-label="Activity log" aria-live={exam.settings?.log_keystrokes ? 'off' : 'polite'} tabIndex={0}>
          {mon.log.length === 0 && <p className={styles.hint}>No activity yet</p>}
          {mon.log.map(l => (
            <div key={l.id} className={`${styles.logRow} ${styles[`log_${l.type}`] || ''}`}>
              {/* Seconds are in the tooltip. */}
              <span className={styles.logTime} title={l.time}>{l.time.replace(/^(\d+:\d+):\d+/, '$1')}</span>
              <div className={styles.logMessage}>
                {l.msg}
                <PasteText text={l.pasteText} />
              </div>
            </div>
          ))}
        </div>
      </section>
    </div>
  )
}

function answerCell(q, ans) {
  if (ans === undefined || ans === null || ans === '') return <span className={styles.cellMuted}>none</span>
  if (q.type === 'multiple_choice') {
    const ok = ans === q.correct
    return <span className={ok ? styles.cellRight : styles.cellWrong}>{letter(ans)}</span>
  }
  if (q.type === 'drawing') return <span className={styles.cellMuted}>drawing</span>
  if (q.type === 'essay') return <span className={styles.cellMuted}>{plural(wordCount(ans), 'word')}</span>
  const text = String(ans)
  return text.length > 28 ? `${text.slice(0, 28)}…` : text
}

// Under a written answer: the points it got, once it has them.
function pointsNote(q, sub) {
  if (q.type === 'multiple_choice') return null
  const g = gradeAnswer(q, sub.answers?.[q.id], sub.grades?.[q.id])
  return g.points === null || g.blank || !g.max ? null : <div className={styles.cellNote}>{g.points} of {g.max}</div>
}

function SubmissionsPanel({ exam, mon, setParam, setTab }) {
  const [attentionOnly, setAttentionOnly] = useState(false)
  const [open, setOpen] = useState(null)
  const cols = exam.questions.slice(0, MAX_QUESTION_COLUMNS)

  const rows = useMemo(() => {
    const perStudent = {}
    for (const e of mon.events) {
      const s = perStudent[e.student_name] || (perStudent[e.student_name] = { briefExits: 0, env: 0, duplicate: false })
      if (e.type === 'brief_exit') s.briefExits += 1
      if (e.type === 'env') s.env += 1
      if (e.type === 'duplicate_submission') s.duplicate = true
    }
    return [...mon.submissions]
      .sort((a, b) => submittedMs(b) - submittedMs(a))
      .map(sub => {
        const extra = perStudent[sub.student_name] || { briefExits: 0, env: 0, duplicate: false }
        const attention = sub.violations > 0 || Boolean(sub.late) || extra.env > 0 || extra.duplicate
        return { sub, ...extra, attention, score: scoreSubmission(exam.questions, sub) }
      })
      .filter(r => !attentionOnly || r.attention)
  }, [mon.submissions, mon.events, exam.questions, attentionOnly])

  const violators = mon.students.filter(x => x.violations > 0).length
  const flags = mon.students.reduce((n, x) => n + (x.envFlags || 0), 0)
  const ungraded = toGrade(exam, mon.submissions)
  // The next row down that needs grading, starting over at the top.
  const nextToGrade = name => {
    const i = rows.findIndex(r => r.sub.student_name === name)
    return [...rows.slice(i + 1), ...rows.slice(0, i)].find(r => r.score.ungraded)?.sub.student_name
  }
  const openRow = useRef()
  const moved = useRef(false)
  function openNext(name) {
    moved.current = true
    setOpen(name)
  }
  // The submission just closed was above or below, so bring this one into view.
  useEffect(() => {
    if (!moved.current) return
    moved.current = false
    openRow.current?.nextElementSibling?.querySelector('[data-grade]')?.focus({ preventScroll: true })
    openRow.current?.scrollIntoView({ block: 'start' })
  }, [open])
  const stillWriting = mon.students.filter(x => !x.submitted).length

  return (
    <div className={styles.stack}>
      <div className={styles.tiles}>
        <Tile value={<>{mon.submissions.length} <small>of {mon.students.length}</small></>} label={mon.isCurrentSitting ? 'Submitted this sitting' : 'Submitted in this sitting'} />
        <Tile {...averageScore(exam, mon.submissions)} />
        {ungraded > 0 && <Tile value={ungraded} label="Still to grade" />}
        <Tile value={violators} label="Students with violations" tone={violators ? 'warn' : ''} />
        <Tile value={flags} label="Environment flags" tone={flags ? 'warn' : ''} />
      </div>

      <div className={styles.rowGap}>
        <SittingPicker mon={mon} setParam={setParam} />
        <label className={styles.checkLabel}>
          <input type="checkbox" checked={attentionOnly} onChange={e => setAttentionOnly(e.target.checked)} />
          Needs attention only
        </label>
        <span style={{ flexGrow: 1 }} />
        <button className="btn-ghost" onClick={mon.exportCsv} disabled={mon.exporting || !mon.submissions.length}>
          <Icon.download />{mon.exporting ? ' Exporting…' : ' Export CSV'}
        </button>
      </div>

      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Student</th>
              <th>Score</th>
              {cols.map((q, i) => <th key={q.id} className={styles.wideOnly} title={q.text}>Q{i + 1}</th>)}
              <th>Attention</th>
              <th className={styles.wideOnly}>Submitted</th>
              <th><span className="sr-only">Answers</span></th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr><td colSpan={cols.length + 5} className={styles.empty}>{mon.submissions.length ? 'No submissions need attention.' : 'No submissions yet.'}</td></tr>
            )}
            {rows.map(r => (
              <React.Fragment key={r.sub.student_name}>
                <tr ref={open === r.sub.student_name ? openRow : null} className={styles.trStudent}>
                  <td>
                    <div className={styles.cellName}>{r.sub.student_name}</div>
                    {r.sub.ip && <div className={styles.cellIp}>{r.sub.ip}</div>}
                  </td>
                  <td>
                    {r.score.ungraded
                      ? <><span className="badge badge-yellow">{r.score.ungraded} to grade</span><div className={styles.cellNote}>{r.score.points} so far, of {r.score.max}</div></>
                      : <span className={`badge ${r.score.points === r.score.max ? 'badge-green' : r.score.points >= r.score.max / 2 ? 'badge-blue' : 'badge-red'}`}>{r.score.points}/{r.score.max}</span>}
                  </td>
                  {cols.map(q => <td key={q.id} className={styles.wideOnly}>{answerCell(q, r.sub.answers?.[q.id])}{pointsNote(q, r.sub)}</td>)}
                  <td>
                    <div className={styles.badgeRow}>
                      {Boolean(r.sub.from_draft) && <span className="badge badge-blue">Handed in by teacher</span>}
                      {r.sub.late && <span className="badge badge-red" title={r.sub.late}>Late: {r.sub.late}</span>}
                      {r.sub.violations > 0 && <span className="badge badge-yellow">{plural(r.sub.violations, 'violation')}</span>}
                      {r.briefExits > 0 && <span className="badge badge-blue">{plural(r.briefExits, 'brief exit')}</span>}
                      {r.env > 0 && <span className="badge badge-yellow">{plural(r.env, 'environment flag')}</span>}
                      {r.duplicate && <span className="badge badge-yellow">duplicate attempt</span>}
                      {!r.attention && r.briefExits === 0 && <span className={styles.cellMuted}>Nothing</span>}
                    </div>
                  </td>
                  <td className={`${styles.cellMuted} ${styles.wideOnly}`}>{clock(submittedMs(r.sub))}</td>
                  <td style={{ textAlign: 'right' }}>
                    <button className={styles.linkBtn} onClick={() => setOpen(o => (o === r.sub.student_name ? null : r.sub.student_name))}>
                      {open === r.sub.student_name ? 'Close' : r.score.ungraded ? 'Grade' : 'Open'}
                    </button>
                  </td>
                </tr>
                {open === r.sub.student_name && (
                  <tr className={styles.trDetail}>
                    <td colSpan={cols.length + 5} style={{ padding: 0 }}>
                      <div className={styles.detailBox}>
                        <SubmissionDetail
                          sub={r.sub}
                          exam={exam}
                          events={mon.events}
                          onGrade={mon.saveGrade}
                          onNext={nextToGrade(r.sub.student_name) ? () => openNext(nextToGrade(r.sub.student_name)) : null}
                        />
                      </div>
                    </td>
                  </tr>
                )}
              </React.Fragment>
            ))}
          </tbody>
        </table>
      </div>

      {exam.questions.length > MAX_QUESTION_COLUMNS && (
        <p className={styles.hint}>Showing the first {MAX_QUESTION_COLUMNS} questions in the table. Open a row for all of them.</p>
      )}
      {mon.isCurrentSitting && exam.is_active && (
        <div className={styles.footNote}>
          <span>{stillWriting ? `${plural(stillWriting, 'student')} still writing. They appear here the moment they submit.` : 'Everyone who joined has submitted.'}</span>
          <button className={styles.linkBtn} onClick={() => setTab('live')}>Watch them in Live</button>
        </div>
      )}
    </div>
  )
}

function SittingsPanel({ mon, setParam }) {
  const total = mon.sessions.length
  return (
    <div className={styles.stack}>
      <p className={styles.bodyText}>
        Each time you open the exam after students have used it, a new sitting starts, so classes never merge into one result list.
      </p>
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead>
            <tr><th>Sitting</th><th>Started</th><th className={styles.wideOnly}>Ended</th><th className={styles.wideOnly}>Students</th><th className={styles.wideOnly}>Submissions</th><th><span className="sr-only">Results</span></th></tr>
          </thead>
          <tbody>
            {mon.sessions.length === 0 && <tr><td colSpan={6} className={styles.empty}>No sittings yet.</td></tr>}
            {mon.sessions.map((s, i) => (
              <tr key={s.id} className={s.id === mon.sid ? styles.trSelected : ''}>
                <td>
                  <span className={styles.badgeRow}><strong>Sitting {total - i}</strong>{s.is_current && <span className={`${styles.status} ${styles.status_open}`}>current</span>}</span>
                  <span className={`${styles.cellMuted} ${styles.narrowOnly}`}>{plural(s.student_count, 'student')}, {s.submission_count} submitted</span>
                </td>
                <td className={styles.cellMuted}>{when(s.started_at)}{s.ended_at && <span className={styles.narrowOnly}>Ended {when(s.ended_at)}</span>}</td>
                <td className={`${styles.cellMuted} ${styles.wideOnly}`}>{s.ended_at ? when(s.ended_at) : (s.is_current ? 'still open' : 'not recorded')}</td>
                <td className={styles.wideOnly}>{s.student_count}</td>
                <td className={styles.wideOnly}>{s.submission_count}</td>
                <td style={{ textAlign: 'right' }}>
                  <button className={styles.linkBtn} onClick={() => setParam({ session: s.is_current ? null : s.id, tab: 'submissions' })}>
                    {s.id === mon.sid ? 'Viewing' : 'View'}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  )
}

function SettingsPanel({ exam, busy, onEdit, onNewCode, onDuplicate, onArchive, onDelete }) {
  const s = exam.settings || {}
  return (
    <div className={styles.stack}>
      <section className="card">
        <p className={styles.cardLabel}>Restrictions and questions</p>
        <dl className={styles.kv}>
          <dt>Navigation away</dt><dd>{s.navigation || 'track'}</dd>
          <dt>Copy and paste</dt><dd>{s.copy_paste || 'track'}</dd>
          <dt>Keystroke logging</dt><dd>{s.log_keystrokes ? 'on' : 'off'}</dd>
          <dt>Time limit</dt><dd>{exam.time_limit > 0 ? `${exam.time_limit} min` : 'none'}</dd>
        </dl>
        <button className="btn-ghost" onClick={onEdit}>Edit exam</button>
      </section>

      <section className="card">
        <p className={styles.cardLabel}>Join code</p>
        <div className={styles.rowGap}>
          <span className={styles.codeChip}>{exam.code}</span>
          <button className="btn-ghost" onClick={onNewCode} disabled={busy}>Generate a new code</button>
        </div>
        <p className={styles.hint}>Students already in the exam keep working. Anyone joining after this needs the new code.</p>
      </section>

      <section className="card">
        <p className={styles.cardLabel}>Copy, archive, delete</p>
        <div className={styles.rowGap}>
          <button className="btn-ghost" onClick={onDuplicate} disabled={busy}>Duplicate exam</button>
          {exam.is_archived
            ? <button className="btn-ghost" onClick={() => onArchive(false)} disabled={busy}>Unarchive</button>
            : <button className="btn-ghost" onClick={() => onArchive(true)} disabled={busy}>Archive</button>}
          <button className="btn-danger" onClick={onDelete} disabled={busy}>Delete exam</button>
        </div>
        <p className={styles.hint}>Archiving closes the exam and moves it out of the list. Results stay. Deleting removes the exam and every result.</p>
      </section>
    </div>
  )
}

function QrDialog({ exam, onClose }) {
  const [src, setSrc] = useState('')
  const url = joinUrl(exam.code)
  useEffect(() => {
    let alive = true
    QRCode.toDataURL(url, { width: 400, margin: 1, color: { dark: '#1a1a1a', light: '#ffffff' } })
      .then(d => { if (alive) setSrc(d) })
      .catch(() => { if (alive) setSrc('') })
    return () => { alive = false }
  }, [url])
  // A native modal dialog: it keeps focus inside, closes on Escape, and gives
  // focus back to the button that opened it.
  const ref = useRef(null)
  useEffect(() => { if (!ref.current.open) ref.current.showModal() }, [])
  const close = () => ref.current.close()
  return (
    <dialog ref={ref} className={styles.dialog} aria-label="Join by QR code" onClose={onClose} onClick={e => { if (e.target === ref.current) close() }}>
      <div className={styles.dialogBody}>
        {src ? <img src={src} alt={`QR code for ${url}`} className={styles.qr} /> : <div className={styles.qr} />}
        <div className={styles.qrCode}>{exam.code}</div>
        <p className={styles.qrUrl}>{url}</p>
        <button className="btn-primary" onClick={close}>Close</button>
      </div>
    </dialog>
  )
}
