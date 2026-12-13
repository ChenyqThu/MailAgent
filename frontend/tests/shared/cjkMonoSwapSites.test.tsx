// @vitest-environment happy-dom
// R3-MONO：动态 t() 落在 11/12px 小字里的地方改用 useCjkMonoSwap。中文界面换成 text-aux，
// 英文界面保持原来的小号字类。各抽一处 text-micro 徽标和 text-meta 徽标看两种语言的渲染。
import { afterAll, afterEach, describe, expect, test } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import i18n from '@shared/i18n'
import { MatterDispatchStateBadge } from '@shared/components/matters/MatterDispatchStateBadge'
import { AttentionPip } from '@shared/components/matters/attention'

const originalLanguage = i18n.language

afterEach(() => cleanup())
afterAll(async () => {
  await i18n.changeLanguage(originalLanguage)
})

describe.each([
  {
    lang: 'zh-CN',
    badge: '等你回答',
    pip: '等待逾期',
    size: 'text-aux',
    absent: ['text-micro', 'text-meta']
  },
  {
    lang: 'en-US',
    badge: 'Waiting on you',
    pip: 'Waiting overdue',
    size: null,
    absent: ['text-aux']
  }
])('$lang', ({ lang, badge, pip, size, absent }) => {
  test('派发状态徽标（原 text-micro）', async () => {
    await i18n.changeLanguage(lang)
    render(<MatterDispatchStateBadge state="awaiting_input" />)
    const el = screen.getByTestId('dispatch-state-badge')
    expect(el.textContent).toBe(badge)
    expect(el.classList.contains(size ?? 'text-micro')).toBe(true)
    for (const cls of absent) expect(el.classList.contains(cls)).toBe(false)
  })

  test('事项提醒徽标（原 text-meta）', async () => {
    await i18n.changeLanguage(lang)
    render(<AttentionPip signal={{ kind: 'wait_overdue', state: 'open' }} />)
    const el = screen.getByText(pip)
    expect(el.classList.contains(size ?? 'text-meta')).toBe(true)
    for (const cls of absent) expect(el.classList.contains(cls)).toBe(false)
  })
})
