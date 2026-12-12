import { test, expect } from '@playwright/test'
import { fakeApi } from './fixtures.js'

const totalCard = page => page.locator('div', { has: page.getByText('Total Applications', { exact: true }) })
  .filter({ hasText: /Total Applications\s*[\d,]+/ }).last()

async function tabTo(page, name, max = 80) {
  for (let i = 0; i < max; i++) {
    await page.keyboard.press('Tab')
    const label = await page.evaluate(() => (document.activeElement && document.activeElement.textContent || '').trim())
    if (name.test(label)) return true
  }
  return false
}

test.describe('phone width', () => {
  test.use({ viewport: { width: 375, height: 812 } })
  test('Apps loads on a phone without the page scrolling sideways', async ({ page }) => {
    await fakeApi(page, { perPart: 2 })
    await page.goto('/dashboard/apps')
    await expect(totalCard(page)).toContainText('16', { timeout: 20000 })
    const { sw, iw } = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }))
    expect(sw).toBeLessThanOrEqual(iw + 1)
  })
  test('the can’t-reach screen fits a phone', async ({ page }) => {
    await fakeApi(page, { me: () => ({ status: 503 }) })
    await page.goto('/dashboard/apps')
    await expect(page.getByRole('alert')).toContainText(/can.t reach quantum/i, { timeout: 15000 })
    const { sw, iw } = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }))
    expect(sw).toBeLessThanOrEqual(iw + 1)
  })
})

test('keyboard only: reach Try again with Tab and press Enter', async ({ page }) => {
  let busy = true
  await fakeApi(page, { me: () => (busy ? { status: 503 } : { status: 200 }), perPart: 2 })
  await page.goto('/dashboard/apps')
  await expect(page.getByRole('alert')).toContainText(/can.t reach quantum/i, { timeout: 15000 })
  expect(await tabTo(page, /^try again$/i)).toBe(true)
  busy = false
  await page.keyboard.press('Enter')
  await expect(totalCard(page)).toContainText('16', { timeout: 20000 })
})

test('the can’t-reach screen retries by itself', async ({ page }) => {
  let busy = true
  await fakeApi(page, { me: () => (busy ? { status: 503 } : { status: 200 }), perPart: 2 })
  await page.goto('/dashboard/apps')
  await expect(page.getByText(/trying again in \d+ s/i)).toBeVisible({ timeout: 15000 })
  busy = false
  await expect(totalCard(page)).toContainText('16', { timeout: 25000 })
})

test('slow connection: first load shows a progress bar, then the data', async ({ page }) => {
  await fakeApi(page, { perPart: 2, partDelayMs: 2500 })
  await page.goto('/dashboard/apps')
  await expect(page.getByRole('status').filter({ hasText: /loading applications/i })).toBeVisible({ timeout: 15000 })
  await expect(totalCard(page)).toContainText('16', { timeout: 30000 })
})

test('keyboard only: reach Retry on a failed refresh', async ({ page }) => {
  await fakeApi(page, { perPart: 2 })
  await page.goto('/dashboard/apps')
  await expect(totalCard(page)).toContainText('16', { timeout: 20000 })
  await page.waitForFunction(() => new Promise(res => {
    const r = indexedDB.open('lq_idb_cache')
    r.onsuccess = () => { const g = r.result.transaction('entries').objectStore('entries').get('apps_feed_copy_v2'); g.onsuccess = () => res(!!g.result) }
    r.onerror = () => res(false)
  }), null, { timeout: 15000 })
  await page.unroute('**/*')
  await fakeApi(page, { version: '2026-12-13T04:00:00.000000+00:00', perPart: 2, partStatus: 409, sbStatus: 503 })
  await page.reload()
  await expect(page.getByRole('alert')).toContainText(/couldn.t refresh/i, { timeout: 20000 })
  expect(await tabTo(page, /^retry$/i, 120)).toBe(true)
})
