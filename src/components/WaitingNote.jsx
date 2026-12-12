import React, { useEffect, useState } from 'react'
import { C, FONT } from '../ui/dashboardKit'

// A loading line that shows how long it has been waiting (2026-12-12), for pages
// whose source is slow and not ours to speed up (e.g. a Google Sheet that can take
// a minute). After slowAfter seconds it adds a hint, so a long wait reads as expected.
export default function WaitingNote({ label, hint, slowAfter = 8 }) {
  const [secs, setSecs] = useState(0)
  useEffect(() => {
    const t0 = Date.now()
    const id = setInterval(() => setSecs(Math.floor((Date.now() - t0) / 1000)), 1000)
    return () => clearInterval(id)
  }, [])
  const slow = secs >= slowAfter
  return (
    <div role="status" aria-live="polite"
      style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', padding: '10px 16px', borderRadius: 10, border: '1px solid var(--card-border)', background: 'var(--card)', color: C.text, fontFamily: FONT, fontSize: 12.5, lineHeight: 1.45, marginBottom: 16 }}>
      <span style={{ fontWeight: 600 }}>{label}…</span>
      <span style={{ color: C.muted, fontVariantNumeric: 'tabular-nums' }}>{secs} s</span>
      {slow && hint && <span style={{ color: C.muted, flex: '1 1 240px' }}>{hint}</span>}
    </div>
  )
}
