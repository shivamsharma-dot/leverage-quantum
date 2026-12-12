// Plain-English messages for failed data reads (2026-12-12). Rate limits and a busy
// database get a readable sentence; other errors keep the technical text, because
// pages match on it to explain setup problems (e.g. a missing column).
export function friendlyReadError(what, status, bodyText) {
  if (status === 401) return 'Your session has ended. Please sign in again.'
  if (status === 429) return 'Too many requests from you in the last few minutes. Wait a minute and try again.'
  if (status >= 500) return 'The database is busy right now. Try again in a moment.'
  return what + ' read failed (' + status + '): ' + String(bodyText || '').slice(0, 500)
}
