// Serves the snapshot files that the Overall and Apps sync workflows write to
// Supabase Storage (bucket quantum-cache), 2026-12-12. The browser never gets a
// storage link: it asks this handler for the manifest, then for each part with the
// stamp it was told. Every request re-checks that part's current stamp in
// public.cache_versions (bumped by a trigger on any change, hand edits included),
// so a file is only served while it still matches the table.
// The caller (api/crm-leads.js) checks sign-in and page access first.
import { checkSnapshot } from '../shared/snapshotCheck.mjs'

export const SNAPSHOT_KINDS = {
  overall: { folder: 'overall/', table: 'overall_bq_daily', part: /^\d{4}-(0[1-9]|1[0-2])$/, max: 24 },
  // Apps parts are ~770 KB each and download much faster straight from Storage than
  // through a Vercel function, so (owner's call, 2026-12-12) Apps gets a link per part
  // valid LINK_SECONDS, handed out only after the same sign-in / access / rate-limit /
  // freshness checks. Overall files are small and stay served through here.
  apps: { folder: 'apps/', table: 'apps_feed', part: /^[0-7]$/, max: 8, signedLinks: true },
}
export const LINK_SECONDS = 60

async function readManifest(kind, readObject) {
  const r = await readObject(kind.folder + 'manifest.json')
  if (!r || !r.ok || !r.buffer) return null
  try { return JSON.parse(Buffer.from(r.buffer).toString('utf8')) } catch { return null }
}

// deps: { readVersions(kindName, parts) -> { part: stamp }, readObject(path) -> { ok, status, buffer } }
export async function handleSnapshot(req, res, deps) {
  res.setHeader('Cache-Control', 'private, no-store')
  const q = req.query || {}
  const kindName = String(q.kind || '')
  const kind = Object.prototype.hasOwnProperty.call(SNAPSHOT_KINDS, kindName) ? SNAPSHOT_KINDS[kindName] : null
  if (!kind) return res.status(400).json({ error: 'Unknown snapshot kind' })

  if (q.part == null) {
    const parts = String(q.parts || '').split(',').filter(Boolean)
    if (!parts.length || parts.length > kind.max || parts.some(p => !kind.part.test(p))) {
      return res.status(400).json({ error: 'Bad parts' })
    }
    const [versions, manifest] = await Promise.all([deps.readVersions(kindName, parts), readManifest(kind, deps.readObject)])
    const c = checkSnapshot({ versions, manifest, wanted: parts })
    if (!c.fresh) return res.status(200).json({ fresh: false, reason: c.reason })
    if (kind.signedLinks && deps.signLinks && String(q.links || '') === '1') {
      // Links get a tighter per-person limit than the route itself; limitLinks has
      // already sent the 429 when it returns true.
      if (deps.limitLinks && await deps.limitLinks()) return
      try {
        const paths = parts.map(p => kind.folder + p + '.json.gz')
        const urls = (await deps.signLinks(paths, LINK_SECONDS)) || {}
        for (const p of parts) {
          const u = urls[kind.folder + p + '.json.gz']
          if (u) c.parts[p] = { ...c.parts[p], url: u }
        }
      } catch { /* no links: the browser fetches the parts through here instead */ }
    }
    return res.status(200).json({ fresh: true, parts: c.parts })
  }

  const part = String(q.part)
  const version = String(q.version || '')
  if (!kind.part.test(part) || !version) return res.status(400).json({ error: 'Bad part or version' })
  const [versions, manifest] = await Promise.all([deps.readVersions(kindName, [part]), readManifest(kind, deps.readObject)])
  const c = checkSnapshot({ versions, manifest, wanted: [part], expected: { [part]: version } })
  if (!c.fresh) return res.status(409).json({ fresh: false, reason: c.reason })
  const obj = await deps.readObject(kind.folder + part + '.json.gz')
  if (!obj || !obj.ok || !obj.buffer) return res.status(502).json({ error: 'Snapshot file unavailable' })
  res.setHeader('Content-Type', 'application/octet-stream')
  return res.status(200).send(Buffer.from(obj.buffer))
}
