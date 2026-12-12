// What a /api/auth?action=me answer means (2026-12-12). Only a 401 is "signed out";
// a 429 or 5xx (or no answer at all) means Quantum is unreachable right now, which
// must not bounce a signed-in person to the sign-in page.
export function classifyMe(status) {
  if (status >= 200 && status < 300) return 'ok'
  if (status === 401) return 'signedOut'
  return 'unavailable'
}

const sleep = ms => new Promise(r => setTimeout(r, ms))

export async function checkMeWithRetry(fetchImpl, { delays = [0, 1000, 2000] } = {}) {
  for (let i = 0; i < delays.length; i++) {
    if (delays[i]) await sleep(delays[i])
    let r
    try { r = await fetchImpl('/api/auth?action=me', { credentials: 'include' }) } catch { continue }
    const kind = classifyMe(r.status)
    if (kind === 'signedOut') return { state: 'signedOut', user: null }
    if (kind === 'ok') {
      const d = await r.json().catch(() => null)
      const user = (d && d.user) || null
      return user ? { state: 'ok', user } : { state: 'signedOut', user: null }
    }
  }
  return { state: 'unavailable', user: null }
}
