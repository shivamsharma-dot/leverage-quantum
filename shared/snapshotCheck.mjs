// Decides whether snapshot files in Supabase Storage may be served (2026-12-12).
// versions: { part: stamp } read from public.cache_versions. A trigger bumps the stamp
// of every part a write touches (each calendar month of overall_bq_daily, or the
// whole of apps_feed), for sync runs and hand edits alike.
// manifest: { v: 2, parts: { part: { bytes, version } } }, written LAST by the sync
// workflow, recording the stamp each part's file was built at.
// expected: optional { part: stamp } the caller was given earlier (file requests).
// Used by lib/snapshotServe.mjs; kept pure so it can be unit tested.
const same = (a, b) => {
  const x = Date.parse(a || ''), y = Date.parse(b || '')
  return Number.isFinite(x) && Number.isFinite(y) && x === y
}

export function checkSnapshot({ versions, manifest, wanted, expected } = {}) {
  if (!Array.isArray(wanted) || !wanted.length) return { fresh: false, reason: 'nothing asked' }
  if (!manifest || manifest.v !== 2 || !manifest.parts || typeof manifest.parts !== 'object') return { fresh: false, reason: 'no manifest' }
  const parts = {}
  for (const p of wanted) {
    const entry = Object.prototype.hasOwnProperty.call(manifest.parts, p) ? manifest.parts[p] : null
    if (!entry) return { fresh: false, reason: 'missing part' }
    const now = versions && versions[p]
    if (!Number.isFinite(Date.parse(now || ''))) return { fresh: false, reason: 'no version' }
    if (!same(entry.version, now)) return { fresh: false, reason: 'stale' }
    if (expected && expected[p] != null && !same(expected[p], now)) return { fresh: false, reason: 'version changed' }
    parts[p] = { bytes: Number(entry.bytes) || 0, version: entry.version }
  }
  return { fresh: true, parts }
}
