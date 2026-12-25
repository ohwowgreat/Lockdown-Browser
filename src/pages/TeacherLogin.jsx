import React, { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import styles from './TeacherLogin.module.css'

const MODES = {
  login:    { title: 'Teacher Login',         button: 'Log In',         url: '/api/auth/login' },
  register: { title: 'Create Account',        button: 'Create Account', url: '/api/auth/register' },
  invite:   { title: 'Create Account',        button: 'Create Account', url: '/api/auth/register' },
  reset:    { title: 'Choose a New Password', button: 'Save Password',  url: '/api/auth/reset' },
}

async function post(url, body) {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    return { ok: res.ok, data: await res.json() }
  } catch {
    return { ok: false, data: { error: 'Could not reach the server. Check your connection and try again.' } }
  }
}

// The login page, and with `link` ('invite' or 'reset') the page behind a
// one-time link. The link's token is in the URL fragment, which browsers do
// not send, so it stays out of server logs.
export default function TeacherLogin({ link }) {
  const nav = useNavigate()
  const { login } = useAuth()
  const [mode, setMode] = useState(link || 'login')
  const [form, setForm] = useState({ email: '', password: '', name: '' })
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [open, setOpen] = useState(false)         // may anyone register?
  const [linkState, setLinkState] = useState(link ? 'checking' : 'none')
  const token = window.location.hash.slice(1)
  const isNew = mode !== 'login'

  useEffect(() => {
    if (link) {
      post('/api/auth/link', { kind: link, token }).then(({ ok, data }) => {
        if (!ok) { setError(data.error); setLinkState('failed'); return }
        if (data.email) setForm(f => ({ ...f, email: data.email }))
        setLinkState('ok')
      })
    } else {
      fetch('/api/auth/register').then(r => r.json()).then(d => setOpen(d.open)).catch(() => {})
    }
  }, [])

  function set(field) {
    return e => setForm(f => ({ ...f, [field]: e.target.value }))
  }

  function switchMode(next) {
    setError('')
    setMode(next)
  }

  async function submit(e) {
    e.preventDefault()
    setError('')
    setLoading(true)
    const { ok, data } = await post(MODES[mode].url, {
      login: { email: form.email, password: form.password, device: localStorage.getItem('ld_device') },
      register: form,
      invite: { ...form, invite: token },
      reset: { token, password: form.password },
    }[mode])
    setLoading(false)
    if (!ok) { setError(data.error); return }
    login(data)
    nav(data.teacher.is_admin ? '/admin' : '/teacher', { replace: Boolean(link) })
  }

  return (
    <div className={styles.wrap}>
      <div className={styles.card}>
        <div className={styles.logo} onClick={() => nav('/')}>ExamLock</div>
        <h1>{MODES[mode].title}</h1>

        {linkState === 'checking' && <p className={styles.toggle}>Checking the link…</p>}
        {linkState === 'failed' && <p className={styles.error} role="alert">{error}</p>}

        {(linkState === 'none' || linkState === 'ok') && (
          <form onSubmit={submit} className={styles.form}>
            {(mode === 'register' || mode === 'invite') && (
              <div className={styles.field}>
                <label htmlFor="name">Your Name</label>
                <input id="name" value={form.name} onChange={set('name')} placeholder="Ms. Smith" autoComplete="name" required />
              </div>
            )}
            <div className={styles.field}>
              <label htmlFor="email">Email</label>
              <input id="email" type="email" value={form.email} onChange={set('email')} placeholder="teacher@school.com" autoComplete="username" readOnly={mode === 'reset'} required />
            </div>
            <div className={styles.field}>
              <label htmlFor="password">{mode === 'reset' ? 'New password' : 'Password'}{isNew && ' (at least 8 characters)'}</label>
              <input id="password" type="password" value={form.password} onChange={set('password')} placeholder="••••••••" autoComplete={isNew ? 'new-password' : 'current-password'} minLength={isNew ? 8 : undefined} required />
            </div>

            {error && <p className={styles.error} role="alert">{error}</p>}

            <button type="submit" className={`btn-primary ${styles.submitBtn}`} disabled={loading}>
              {loading ? 'Please wait...' : MODES[mode].button}
            </button>
          </form>
        )}

        <p className={styles.toggle}>
          {link
            ? <button onClick={() => nav('/teacher/login')}>Go to login</button>
            : mode === 'register'
              ? <>Have an account? <button onClick={() => switchMode('login')}>Log in</button></>
              : open
                ? <>No account? <button onClick={() => switchMode('register')}>Register</button></>
                : 'New here, or forgot your password? Ask your administrator for a link.'
          }
        </p>
      </div>
    </div>
  )
}
