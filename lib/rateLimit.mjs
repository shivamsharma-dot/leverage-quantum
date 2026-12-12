// Rate limiting (2026-12-12). One atomic counter per key in Postgres
// (public.rate_hit, see supabase/sql/rate_limits_setup.sql), called with the
// service key. Fails OPEN: if the counter can't be reached the request is
// allowed, so a database hiccup never locks people out of Quantum.
import { supabaseAdmin } from './auth.mjs'

export function clientIp(req) {
  const xf = String((req.headers && req.headers['x-forwarded-for']) || '').split(',')[0].trim()
  return xf || String((req.headers && req.headers['x-real-ip']) || '') || 'unknown'
}

// Returns true when the request may go ahead.
export async function rateLimit(key, windowSeconds, max) {
  try {
    const r = await supabaseAdmin('rpc/rate_hit', {
      method: 'POST',
      body: JSON.stringify({ p_key: String(key).slice(0, 200), p_window_seconds: windowSeconds, p_max: max }),
      signal: AbortSignal.timeout(3000),
    })
    if (!r.ok) return true
    return (await r.json()) !== false
  } catch {
    return true
  }
}

// Sends a 429 and returns true when the limit is hit, so callers can write
//   if (await limited(res, key, 600, 30)) return
export async function limited(res, key, windowSeconds, max) {
  if (await rateLimit(key, windowSeconds, max)) return false
  res.setHeader('Retry-After', String(windowSeconds))
  res.status(429).json({ error: 'Too many requests. Please wait a few minutes and try again.' })
  return true
}
