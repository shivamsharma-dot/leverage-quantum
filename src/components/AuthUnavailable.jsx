import React, { useState } from 'react'
import { C, FONT } from '../ui/dashboardKit'

// Shown when the "who am I" check cannot get an answer (server busy or offline),
// instead of sending a signed-in person to the sign-in page (2026-12-12).
export default function AuthUnavailable({ onRetry }) {
  const [busy, setBusy] = useState(false)
  const retry = async () => {
    if (busy) return
    setBusy(true)
    try { await onRetry() } finally { setBusy(false) }
  }
  return (
    <div style={{ minHeight: '100dvh', display: 'grid', placeItems: 'center', padding: 24, fontFamily: FONT, background: 'var(--bg, #F8FAFC)' }}>
      <div role="alert" style={{ maxWidth: 420, width: '100%', padding: '28px 24px', borderRadius: 14, border: '1px solid var(--card-border)', background: 'var(--card)', boxShadow: '0 1px 4px rgba(15,23,42,0.04)', display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ fontSize: 18, fontWeight: 800, color: C.text }}>Can’t reach Quantum right now</div>
        <div style={{ fontSize: 13.5, lineHeight: 1.5, color: C.muted }}>
          Your session is fine; the server didn’t answer. This usually clears in a few seconds.
        </div>
        <button type="button" onClick={retry} disabled={busy}
          style={{ alignSelf: 'flex-start', minHeight: 40, padding: '0 18px', borderRadius: 8, border: 'none', background: C.navy, color: '#fff', fontWeight: 700, fontSize: 13, fontFamily: FONT, cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.6 : 1, transition: 'opacity 150ms ease' }}>
          {busy ? 'Trying…' : 'Try again'}
        </button>
      </div>
    </div>
  )
}
