// Rules for the Apps page's browser copy (IndexedDB), 2026-12-12.
// A copy holds the snapshot's gzipped parts (cheap to save, no big structured clone)
// and expires after 24 hours, so student-level rows don't sit on a device forever.
export const COPY_TTL_MS = 24 * 60 * 60 * 1000
const CLOCK_SKEW_MS = 5 * 60 * 1000

export function isCopyUsable(copy, now = Date.now()) {
  if (!copy || copy.v !== 2 || !Number.isFinite(copy.ts)) return false
  if (copy.ts > now + CLOCK_SKEW_MS) return false
  if (now - copy.ts > COPY_TTL_MS) return false
  return Array.isArray(copy.parts) && copy.parts.length > 0
}

// Same data? Compare snapshot versions when both sides have one, else sync times.
export function copyMatches(copy, live) {
  if (!copy || !live) return false
  if (copy.version && live.version) return copy.version === live.version
  const a = Date.parse(copy.syncedAt || ''), b = Date.parse(live.syncedAt || '')
  return Number.isFinite(a) && Number.isFinite(b) && a === b
}
