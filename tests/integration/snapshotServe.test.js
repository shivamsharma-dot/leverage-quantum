// @vitest-environment node
import { describe, it, expect, vi } from 'vitest'
import { handleSnapshot } from '../../lib/snapshotServe.mjs'

const V = '2026-12-12T05:00:00.123+00:00'
const overallManifest = { v: 2, parts: { '2026-11': { bytes: 111, version: V }, '2026-12': { bytes: 222, version: V } } }
const appsManifest = { v: 2, parts: Object.fromEntries([...'01234567'].map(p => [p, { bytes: 10, version: V }])) }

function mockRes() {
  const r = { headers: {}, statusCode: 200, body: undefined }
  r.setHeader = (k, v) => { r.headers[k] = v }
  r.status = c => { r.statusCode = c; return r }
  r.json = b => { r.body = b; return r }
  r.send = b => { r.body = b; return r }
  return r
}
function deps({ version = V, manifests = { 'overall/manifest.json': overallManifest, 'apps/manifest.json': appsManifest }, files = {} } = {}) {
  return {
    readVersions: vi.fn(async (kind, parts) => Object.fromEntries(parts.map(p => [p, version]))),
    readObject: vi.fn(async path => {
      if (manifests[path]) return { ok: true, status: 200, buffer: Buffer.from(JSON.stringify(manifests[path])) }
      if (files[path]) return { ok: true, status: 200, buffer: files[path] }
      return { ok: false, status: 404, buffer: null }
    }),
  }
}

describe('handleSnapshot: manifest requests', () => {
  it('returns fresh, the version and part sizes when everything matches', async () => {
    const res = mockRes(); const d = deps()
    await handleSnapshot({ query: { kind: 'overall', parts: '2026-11,2026-12' } }, res, d)
    expect(res.statusCode).toBe(200)
    expect(res.body).toEqual({ fresh: true, parts: { '2026-11': { bytes: 111, version: V }, '2026-12': { bytes: 222, version: V } } })
    expect(d.readVersions).toHaveBeenCalledWith('overall', ['2026-11', '2026-12'])
    expect(res.headers['Cache-Control']).toMatch(/no-store/)
  })
  it('says not fresh when the table changed since the files were built', async () => {
    const res = mockRes()
    await handleSnapshot({ query: { kind: 'overall', parts: '2026-11' } }, res, deps({ version: '2026-12-12T09:00:00Z' }))
    expect(res.statusCode).toBe(200)
    expect(res.body).toEqual({ fresh: false, reason: 'stale' })
  })
  it('says not fresh when there is no manifest', async () => {
    const res = mockRes()
    await handleSnapshot({ query: { kind: 'apps', parts: '0' } }, res, deps({ manifests: {} }))
    expect(res.body.fresh).toBe(false)
  })
  it('rejects bad kinds and bad or too many parts', async () => {
    for (const query of [{ kind: 'users', parts: '0' }, { kind: 'overall', parts: '' }, { kind: 'overall', parts: '2026-13x' },
      { kind: 'apps', parts: '9' }, { kind: 'overall', parts: Array.from({ length: 25 }, (_, i) => '2025-' + String(i % 12 + 1).padStart(2, '0')).join(',') }]) {
      const res = mockRes()
      await handleSnapshot({ query }, res, deps())
      expect(res.statusCode).toBe(400)
    }
  })
})

describe('handleSnapshot: file requests', () => {
  const gz = Buffer.from([0x1f, 0x8b, 8, 0])
  it('streams the stored bytes when the version still matches', async () => {
    const res = mockRes(); const d = deps({ files: { 'apps/3.json.gz': gz } })
    await handleSnapshot({ query: { kind: 'apps', part: '3', version: V } }, res, d)
    expect(res.statusCode).toBe(200)
    expect(Buffer.compare(res.body, gz)).toBe(0)
    expect(res.headers['Content-Type']).toBe('application/octet-stream')
    expect(res.headers['Cache-Control']).toMatch(/private/)
    expect(d.readObject).toHaveBeenCalledWith('apps/3.json.gz')
  })
  it('refuses with 409 when the version moved on', async () => {
    const res = mockRes()
    await handleSnapshot({ query: { kind: 'apps', part: '3', version: '2026-01-01T00:00:00Z' } }, res, deps({ files: { 'apps/3.json.gz': gz } }))
    expect(res.statusCode).toBe(409)
    expect(res.body.fresh).toBe(false)
  })
  it('never reads a path outside the snapshot folders', async () => {
    const res = mockRes(); const d = deps()
    await handleSnapshot({ query: { kind: 'overall', part: '../apps/manifest', version: V } }, res, d)
    expect(res.statusCode).toBe(400)
    expect(d.readObject).not.toHaveBeenCalledWith(expect.stringContaining('..'))
  })
  it('returns 502 when storage fails, and 400 without a version', async () => {
    let res = mockRes()
    await handleSnapshot({ query: { kind: 'overall', part: '2026-11', version: V } }, res, deps())
    expect(res.statusCode).toBe(502)
    res = mockRes()
    await handleSnapshot({ query: { kind: 'overall', part: '2026-11' } }, res, deps())
    expect(res.statusCode).toBe(400)
  })
})

describe('handleSnapshot: 60-second links for Apps (2026-12-12)', () => {
  const signer = (fail = false) => vi.fn(async (paths, seconds) => {
    if (fail) throw new Error('sign failed')
    return Object.fromEntries(paths.map(p => [p, 'https://store.test/sign/' + p + '?token=t&s=' + seconds]))
  })
  it('adds a link per part, signed for 60 seconds, after the checks pass', async () => {
    const res = mockRes(); const d = { ...deps(), signLinks: signer() }
    await handleSnapshot({ query: { kind: 'apps', parts: '0,7', links: '1' } }, res, d)
    expect(d.signLinks).toHaveBeenCalledWith(['apps/0.json.gz', 'apps/7.json.gz'], 60)
    expect(res.body.fresh).toBe(true)
    expect(res.body.parts['0']).toEqual({ bytes: 10, version: V, url: 'https://store.test/sign/apps/0.json.gz?token=t&s=60' })
    expect(res.body.parts['7'].url).toMatch(/apps\/7\.json\.gz/)
  })
  it('never signs links for Overall', async () => {
    const res = mockRes(); const d = { ...deps(), signLinks: signer() }
    await handleSnapshot({ query: { kind: 'overall', parts: '2026-11', links: '1' } }, res, d)
    expect(d.signLinks).not.toHaveBeenCalled()
    expect(res.body.parts['2026-11'].url).toBeUndefined()
  })
  it('does not sign anything when the files are out of date', async () => {
    const res = mockRes(); const d = { ...deps({ version: '2026-12-12T09:00:00Z' }), signLinks: signer() }
    await handleSnapshot({ query: { kind: 'apps', parts: '0', links: '1' } }, res, d)
    expect(res.body.fresh).toBe(false)
    expect(d.signLinks).not.toHaveBeenCalled()
  })
  it('still answers fresh, without links, when signing fails', async () => {
    const res = mockRes(); const d = { ...deps(), signLinks: signer(true) }
    await handleSnapshot({ query: { kind: 'apps', parts: '0', links: '1' } }, res, d)
    expect(res.statusCode).toBe(200)
    expect(res.body).toEqual({ fresh: true, parts: { 0: { bytes: 10, version: V } } })
  })
})

describe('handleSnapshot: links only on request, with their own limit', () => {
  const signer = () => vi.fn(async paths => Object.fromEntries(paths.map(p => [p, 'https://store.test/' + p])))
  it('a plain freshness check never signs links', async () => {
    const res = mockRes(); const d = { ...deps(), signLinks: signer() }
    await handleSnapshot({ query: { kind: 'apps', parts: '0' } }, res, d)
    expect(d.signLinks).not.toHaveBeenCalled()
    expect(res.body.parts['0'].url).toBeUndefined()
  })
  it('stops when the link limit is used up, before signing', async () => {
    const res = mockRes(); const d = { ...deps(), signLinks: signer(), limitLinks: vi.fn(async () => true) }
    await handleSnapshot({ query: { kind: 'apps', parts: '0', links: '1' } }, res, d)
    expect(d.limitLinks).toHaveBeenCalledTimes(1)
    expect(d.signLinks).not.toHaveBeenCalled()
    expect(res.body).toBeUndefined()
  })
  it('checks the link limit only when links are asked for', async () => {
    const res = mockRes(); const d = { ...deps(), signLinks: signer(), limitLinks: vi.fn(async () => false) }
    await handleSnapshot({ query: { kind: 'apps', parts: '0' } }, res, d)
    expect(d.limitLinks).not.toHaveBeenCalled()
  })
})
