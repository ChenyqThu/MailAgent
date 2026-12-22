import { test } from '../lib/test'

test('shell', async ({ app }) => {
  await app.open('today')
  await app.capture('shell', { shell: true })
})

test('search', async ({ app }) => {
  await app.open('today')
  await app.overlay(() => app.page.keyboard.press('Meta+k'))
  await app.capture('search')
})

test('search-query', async ({ app }) => {
  await app.open('today')
  await app.overlay(async () => {
    await app.page.keyboard.press('Meta+k')
    await app.page.keyboard.type('launch')
  })
  await app.capture('search-query')
})

test('search-tab', async ({ app }) => {
  await app.open('search')
  await app.capture('search-tab')
})

test('notifications', async ({ app }) => {
  await app.open('today')
  await app.overlay(() => app.page.getByRole('button', { name: /^通知中心/ }).click())
  await app.capture('notifications')
})

test('shortcuts', async ({ app }) => {
  await app.open('today')
  await app.overlay(() => app.page.getByRole('button', { name: '快捷键' }).click())
  await app.capture('shortcuts')
})
