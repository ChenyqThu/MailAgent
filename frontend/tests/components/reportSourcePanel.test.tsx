// @vitest-environment happy-dom
//
// 只用键盘看报告里的邮件：聚焦看摘要，空格或回车打开溯源，Esc 关掉后回到原来那一行。
import { afterEach, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn() }))

import i18n from '@shared/i18n'
import type { ReportEmailItemBlock } from '@shared/api/types'
import { EmailItemBlock } from '../../src/shared/components/agents/blocks/EmailItemBlock'
import { EmailSourcePanel } from '../../src/shared/components/agents/EmailSourcePanel'
import { FIXED_RENDER, type ReportEmailItemForPanel } from '../../src/shared/components/agents/lib'

await i18n.changeLanguage('zh-CN')
afterEach(cleanup)

const BLOCK: ReportEmailItemBlock = {
  type: 'email_item',
  internal_id: 12345,
  subject: '合同续约',
  sender_name: '王敏',
  time: '2026-12-10T09:00:00Z',
  ai_summary: '对方催问续约价格',
  source: { notion_url: null, app_deeplink: '' }
}

const onOpen = vi.fn()
function Report(): React.ReactElement {
  const [email, setEmail] = useState<ReportEmailItemForPanel | null>(null)
  return (
    <>
      <EmailItemBlock
        block={BLOCK}
        ctx={{
          ...FIXED_RENDER,
          onOpenEmail: (b) => {
            onOpen()
            setEmail(b)
          },
          onJump: () => {}
        }}
      />
      <EmailSourcePanel email={email} onClose={() => setEmail(null)} />
    </>
  )
}

test('聚焦出摘要；空格打开，焦点进面板；Esc 关闭，焦点回到那一行', async () => {
  render(<Report />)
  const row = document.getElementById('email-12345')!
  expect(screen.queryByText('对方催问续约价格')).toBeNull()
  fireEvent.focus(row)
  expect(screen.getByText('对方催问续约价格')).toBeTruthy()

  row.focus()
  // 返回 false = 已拦下默认行为（空格会滚动页面）。
  expect(fireEvent.keyDown(row, { key: ' ' })).toBe(false)
  const dialog = await screen.findByRole('dialog', { name: '邮件溯源' })
  await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true))
  expect(dialog.textContent).not.toContain('12345')
  // 点面板里的文字时焦点落在面板上，而不是掉到页面上：掉出去之后 Esc 就关不掉了。
  expect(dialog.getAttribute('tabindex')).toBe('-1')

  fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
  await waitFor(() => expect(document.activeElement).toBe(row))
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
})

test('焦点在行内「溯源」按钮上时，回车只由按钮处理，行不再打开一次', () => {
  onOpen.mockClear()
  render(<Report />)
  expect(fireEvent.keyDown(screen.getByRole('button', { name: '溯源' }), { key: 'Enter' })).toBe(
    true
  )
  expect(onOpen).not.toHaveBeenCalled()
})

test('优先级按界面语言显示，不露原始的「🔴 紧急」', async () => {
  await i18n.changeLanguage('en-US')
  try {
    render(
      <>
        <EmailItemBlock
          block={{ ...BLOCK, priority: '🔴 紧急' }}
          ctx={{ ...FIXED_RENDER, onOpenEmail: () => {}, onJump: () => {} }}
        />
        <EmailSourcePanel
          email={{ ...BLOCK, priority: '🔴 紧急' } as ReportEmailItemForPanel}
          onClose={() => {}}
        />
      </>
    )
    expect(screen.queryByText(/紧急|🔴/)).toBeNull()
    expect(screen.getAllByText('Critical').length).toBeGreaterThanOrEqual(2)
  } finally {
    await i18n.changeLanguage('zh-CN')
  }
})

test('类别按界面语言显示，不露存储原值「🤝 会议通知」', async () => {
  await i18n.changeLanguage('en-US')
  try {
    render(
      <>
        <EmailItemBlock
          block={{ ...BLOCK, category: '🤝 会议通知' }}
          ctx={{ ...FIXED_RENDER, onOpenEmail: () => {}, onJump: () => {} }}
        />
        <EmailSourcePanel
          email={{ ...BLOCK, category: '🤝 会议通知' } as ReportEmailItemForPanel}
          onClose={() => {}}
        />
      </>
    )
    expect(screen.queryByText(/会议通知/)).toBeNull()
    expect(screen.getAllByText(i18n.t('list.category.meeting')).length).toBeGreaterThanOrEqual(2)
  } finally {
    await i18n.changeLanguage('zh-CN')
  }
})
