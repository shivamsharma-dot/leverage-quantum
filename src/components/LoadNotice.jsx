import React from 'react'
import { C, FONT } from '../ui/dashboardKit'

// One-line status for a page's data (2026-12-12): first-load progress, a quiet
// "refreshing" note while a saved copy is on screen, or a failed refresh with Retry.
// state: null | 'loading' | 'refreshing' | 'refresh-failed' | 'copy-failed'
const timeFmt = d => (d instanceof Date && !Number.isNaN(d.getTime()))
  ? d.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
  : 'earlier'

const box = {
  display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap',
  padding: '10px 16px', borderRadius: 10, border: '1px solid var(--card-border)',
  background: 'var(--card)', color: C.text, fontFamily: FONT, fontSize: 12.5, lineHeight: 1.45,
  overflowWrap: 'anywhere',
}

export default function LoadNotice({ state, label = 'Loading', progress, copyTime, onRetry }) {
  if (!state) return null
  if (state === 'loading') {
    const has = typeof progress === 'number' && Number.isFinite(progress)
    const pct = has ? Math.round(Math.min(1, Math.max(0, progress)) * 100) : null
    return (
      <div role="status" aria-live="polite" style={{ ...box, flexDirection: 'column', alignItems: 'stretch', gap: 8 }}>
        <span style={{ fontWeight: 600 }}>{label}…{has ? ' ' + pct + '%' : ''}</span>
        {has && (
          <div role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} aria-label={label}
            style={{ height: 6, borderRadius: 999, background: 'var(--navy-tint)', overflow: 'hidden' }}>
            <div style={{ width: pct + '%', height: '100%', borderRadius: 999, background: C.blue, transition: 'width 200ms ease' }} />
          </div>
        )}
      </div>
    )
  }
  if (state === 'refreshing') {
    return (
      <div role="status" aria-live="polite" style={{ ...box, color: C.muted }}>
        Refreshing… showing the copy from {timeFmt(copyTime)} until the latest data arrives.
      </div>
    )
  }
  if (state === 'copy-failed') {
    return (
      <div role="status" aria-live="polite" style={{ ...box, color: C.muted }}>
        This browser couldn’t keep a copy of the data (its storage may be full), so your next visit downloads it again.
      </div>
    )
  }
  return (
    <div role="alert" style={box}>
      <span style={{ flex: '1 1 240px' }}>Couldn’t refresh. Showing the copy from {timeFmt(copyTime)}.</span>
      {onRetry && (
        <button type="button" className="lq-notice-btn" onClick={onRetry}
          style={{ minHeight: 40, padding: '0 16px', borderRadius: 8, border: '1px solid var(--card-border)', background: 'var(--card)', color: C.navy, fontWeight: 700, fontFamily: FONT, fontSize: 12.5, cursor: 'pointer', transition: 'background 150ms ease, box-shadow 150ms ease' }}>
          Retry
        </button>
      )}
    </div>
  )
}
