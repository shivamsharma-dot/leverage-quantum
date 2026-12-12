import React, { useEffect, useRef, useState } from 'react'
import { C, FONT } from '../ui/dashboardKit'

// Shown when the "who am I" check cannot get an answer (server busy or offline),
// instead of sending a signed-in person to the sign-in page (2026-12-12).
// It also retries by itself: a countdown of autoRetrySeconds (starts again after each
// failed try), and straight away when the browser reports it is back online.
export default function AuthUnavailable({ onRetry, autoRetrySeconds = 15 }) {
  const [busy, setBusy] = useState(false)
  const [left, setLeft] = useState(autoRetrySeconds)
  const busyRef = useRef(false)
  const retryRef = useRef(null)
  const retry = async () => {
    if (busyRef.current) return
    busyRef.current = true
    setBusy(true)
    try { await onRetry() } finally {
      busyRef.current = false
      setBusy(false)
      setLeft(autoRetrySeconds)
    }
  }
  retryRef.current = retry

  useEffect(() => {
    if (!autoRetrySeconds || busy) return undefined
    const id = setInterval(() => setLeft(n => Math.max(0, n - 1)), 1000)
    return () => clearInterval(id)
  }, [autoRetrySeconds, busy])

  useEffect(() => {
    if (autoRetrySeconds > 0 && left === 0 && !busy) retryRef.current()
  }, [left, busy, autoRetrySeconds])

  useEffect(() => {
    const onOnline = () => retryRef.current()
    window.addEventListener('online', onOnline)
    return () => window.removeEventListener('online', onOnline)
  }, [])

  return (
    <div style={{ minHeight: '100dvh', display: 'grid', placeItems: 'center', padding: 24, fontFamily: FONT, background: 'var(--bg, #F8FAFC)' }}>
      <div role="alert" style={{ maxWidth: 420, width: '100%', padding: '28px 24px', borderRadius: 14, border: '1px solid var(--card-border)', background: 'var(--card)', boxShadow: '0 1px 4px rgba(15,23,42,0.04)', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ fontSize: 18, fontWeight: 800, color: C.text }}>Can’t reach Quantum right now</div>
        <div style={{ fontSize: 13.5, lineHeight: 1.5, color: C.muted }}>
          Your session is fine; the server didn’t answer. This usually clears in a few seconds.
        </div>
        <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}>
          <button type="button" className="lq-notice-btn" onClick={retry} disabled={busy}
            style={{ minHeight: 40, padding: '0 18px', borderRadius: 8, border: 'none', background: C.navy, color: '#fff', fontWeight: 700, fontSize: 13, fontFamily: FONT, cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.6 : 1, transition: 'opacity 150ms ease' }}>
            {busy ? 'Trying…' : 'Try again'}
          </button>
          {autoRetrySeconds > 0 && !busy && (
            <span aria-live="polite" style={{ fontSize: 12.5, color: C.muted, fontVariantNumeric: 'tabular-nums' }}>Trying again in {left} s</span>
          )}
        </div>
      </div>
    </div>
  )
}
