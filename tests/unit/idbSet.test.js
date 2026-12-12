import { describe, it, expect } from 'vitest'
import { idbSet } from '../../src/lib/idbCache.js'

describe('idbSet', () => {
  it('reports false instead of throwing when the browser cannot store anything', async () => {
    // jsdom has no IndexedDB, the same as a browser that refuses storage.
    expect(await idbSet('k', { a: 1 })).toBe(false)
  })
})
