// @vitest-environment happy-dom
//
// 周期会议的范围选择：标题写明是哪场会、要做什么，按钮写明动作和日期。

import { afterAll, afterEach, expect, test } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

import i18n from '@shared/i18n'
import { RecurrenceScopeDialog } from '@shared/components/calendar/RecurrenceScopeDialog'

afterEach(cleanup)
afterAll(() => i18n.changeLanguage('zh-CN'))

const date = new Date(2026, 11, 16)
const noop = (): void => {}

test.each([
  ['zh-CN', 'delete', '删除「周会」', ['删除 12月16日 这一场', '删除这一场及以后', '删除整个系列']],
  [
    'zh-CN',
    'save',
    '保存对「周会」的修改',
    ['只改 12月16日 这一场', '改这一场及以后', '改整个系列']
  ],
  [
    'en-US',
    'delete',
    'Delete "周会"',
    [
      'Delete only the Dec 16 occurrence',
      'Delete this and later occurrences',
      'Delete the entire series'
    ]
  ]
] as const)('%s %s', async (locale, verb, title, buttons) => {
  await i18n.changeLanguage(locale)
  render(
    <RecurrenceScopeDialog
      open
      verb={verb}
      title="周会"
      date={date}
      body=""
      onSelect={noop}
      onCancel={noop}
    />
  )
  expect(screen.getByRole('dialog', { name: title })).toBeTruthy()
  for (const name of buttons) expect(screen.getByRole('button', { name })).toBeTruthy()
})

test.each([
  ['delete', 'bg-destructive'],
  ['save', 'bg-coral/100']
] as const)('%s：主按钮用 %s', async (verb, color) => {
  await i18n.changeLanguage('zh-CN')
  render(
    <RecurrenceScopeDialog
      open
      verb={verb}
      title="周会"
      date={date}
      body=""
      onSelect={noop}
      onCancel={noop}
    />
  )
  const primary = screen.getByRole('button', { name: /12月16日/ })
  expect(primary.className.split(' ')).toContain(color)
})
