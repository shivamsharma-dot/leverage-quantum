import { test, expect } from '@playwright/test'
import { fakeApi, appsRow, waitForAppsCopy, reloadKeepingStorage } from './fixtures.js'

// The KPI card whose label is exactly "Total Applications" (label and value are siblings).
const totalCard = page => page.locator('div', { has: page.getByText('Total Applications', { exact: true }) })
  .filter({ hasText: /Total Applications\s*[\d,]+/ }).last()

test('first visit downloads the Apps parts from their 60-second links, without cookies', async ({ page }) => {
  const calls = await fakeApi(page, { perPart: 2, links: true })
  await page.goto('/dashboard/apps')
  await expect(totalCard(page)).toContainText('16', { timeout: 20000 })
  expect(calls.filter(c => c.startsWith('LINK part')).length).toBe(8)
  expect(calls.filter(c => c.includes('WITH COOKIE'))).toEqual([])
  expect(calls.filter(c => c.includes('source=snapshot') && c.includes('part=')).length).toBe(0)
})

test('when the links fail, each part comes through Quantum instead', async ({ page }) => {
  const calls = await fakeApi(page, { perPart: 2, links: true, linkStatus: 400 })
  await page.goto('/dashboard/apps')
  await expect(totalCard(page)).toContainText('16', { timeout: 20000 })
  expect(calls.filter(c => c.includes('source=snapshot') && c.includes('part=')).length).toBe(8)
})

test('without links, the parts come through Quantum', async ({ page }) => {
  const calls = await fakeApi(page, { perPart: 2 })
  await page.goto('/dashboard/apps')
  await expect(totalCard(page)).toContainText('16', { timeout: 20000 })
  expect(calls.filter(c => c.includes('source=snapshot') && c.includes('part=')).length).toBe(8)
})

test('falls back to the table read when the snapshot is not current', async ({ page }) => {
  await fakeApi(page, { snapshot: 'stale', sbRows: Array.from({ length: 5 }, (_, i) => appsRow(i)) })
  await page.goto('/dashboard/apps')
  await expect(totalCard(page)).toContainText('5', { timeout: 20000 })
})

test('a busy server shows "Can\'t reach Quantum" with Try again, not the sign-in page', async ({ page }) => {
  let busy = true
  await fakeApi(page, { me: () => (busy ? { status: 503 } : { status: 200 }) })
  await page.goto('/dashboard/apps')
  await expect(page.getByRole('alert')).toContainText(/can.t reach quantum/i, { timeout: 15000 })
  expect(page.url()).not.toContain('/login')
  busy = false
  await page.getByRole('button', { name: /try again/i }).click()
  await expect(totalCard(page)).toContainText('16', { timeout: 20000 })
})

test('a real 401 still goes to the sign-in page', async ({ page }) => {
  await fakeApi(page, { me: () => ({ status: 401 }) })
  await page.goto('/dashboard/apps')
  await expect(page).toHaveURL(/\/login/, { timeout: 15000 })
})

test('a reload paints the browser copy, and a failed refresh offers Retry', async ({ page }) => {
  test.slow() // several waits in a row; on a busy machine the default 45 s is not enough
  await fakeApi(page, { perPart: 2 })
  await page.goto('/dashboard/apps')
  await expect(totalCard(page)).toContainText('16', { timeout: 20000 })
  await waitForAppsCopy(page)
  // Newer data on the server, but nothing can be downloaded right now.
  let broken = true
  await page.unroute('**/*')
  await fakeApi(page, { version: '2026-12-13T04:00:00.000000+00:00', perPart: 3, partStatus: () => (broken ? 409 : 200), sbStatus: () => (broken ? 503 : 200) })
  await reloadKeepingStorage(page)
  await expect(totalCard(page)).toContainText('16', { timeout: 20000 })
  const alert = page.getByRole('alert')
  await expect(alert).toContainText(/couldn.t refresh/i, { timeout: 20000 })
  broken = false
  await alert.getByRole('button', { name: /retry/i }).click()
  await expect(totalCard(page)).toContainText('24', { timeout: 20000 })
  await expect(page.getByRole('alert')).toHaveCount(0)
})

test('an empty refresh never replaces a good copy', async ({ page }) => {
  test.slow() // several waits in a row; on a busy machine the default 45 s is not enough
  await fakeApi(page, { perPart: 2 })
  await page.goto('/dashboard/apps')
  await expect(totalCard(page)).toContainText('16', { timeout: 20000 })
  await waitForAppsCopy(page)
  await page.unroute('**/*')
  await fakeApi(page, { version: '2026-12-13T04:00:00.000000+00:00', snapshot: 'stale', sbRows: [], syncedAt: '2026-12-13T04:01:59+00:00' })
  await reloadKeepingStorage(page)
  await expect(page.getByRole('alert')).toContainText(/couldn.t refresh/i, { timeout: 20000 })
  await expect(totalCard(page)).toContainText('16')
})

test('Refresh cannot be double-clicked into two loads', async ({ page }) => {
  const calls = await fakeApi(page, { perPart: 2 })
  await page.goto('/dashboard/apps')
  await expect(totalCard(page)).toContainText('16', { timeout: 20000 })
  const before = calls.filter(c => c.includes('part=')).length
  const btn = page.getByRole('button', { name: /^refresh/i })
  await btn.dblclick()
  await expect(totalCard(page)).toContainText('16')
  await expect(btn).toHaveText(/^Refresh$/, { timeout: 15000 })
  const after = calls.filter(c => c.includes('part=')).length
  expect(after - before).toBe(8)
})
