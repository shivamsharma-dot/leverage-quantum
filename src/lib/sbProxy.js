// Reads a dashboard cache table through /api/crm-leads?source=sbcache (2026-12-12).
// These tables are no longer readable with the public anon key; the server checks
// the session and page access, then runs the same PostgREST query with the service
// key. `params` is the URLSearchParams the caller already built for PostgREST.
// Range / Prefer headers are passed through under x-sb-* names, and the server
// returns Content-Range as X-Content-Range.
export function sbProxyFetch(table, params, { range, prefer, signal } = {}) {
  const headers = {}
  if (range) headers['x-sb-range'] = range
  if (prefer) headers['x-sb-prefer'] = prefer
  const url = '/api/crm-leads?source=sbcache&t=' + encodeURIComponent(table) + '&q=' + encodeURIComponent(params.toString())
  const init = { credentials: 'include', headers }
  if (signal) init.signal = signal
  return fetch(url, init)
}
