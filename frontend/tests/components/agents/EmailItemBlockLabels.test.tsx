// @vitest-environment happy-dom
//
// 报告里的邮件条目：徽章和「处理方式」跟随界面语言。新报告给 badge_keys，老报告只有中文 badges，
// 两种都要按当前语言显示；没登记的值原样显示。
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

import i18n from '@shared/i18n'
import type { ReportEmailItemBlock } from '@shared/api/types'
import { EmailItemBlock } from '../../../src/shared/components/agents/blocks/EmailItemBlock'
import type { RenderCtx } from '../../../src/shared/components/agents/lib'

const ctx: RenderCtx = {
  layout: 'console',
  rowStyle: 'list',
  dense: true,
  aiSummary: 'hover',
  onOpenEmail: vi.fn(),
  onJump: vi.fn()
}

function block(over: Partial<ReportEmailItemBlock>): ReportEmailItemBlock {
  return {
    type: 'email_item',
    internal_id: 1,
    subject: 'Q3 plan',
    sender_name: 'Alice',
    time: '2026-06-08T09:00:00',
    source: { notion_url: null, app_deeplink: 'mailagent://email/1' },
    ...over
  }
}

beforeAll(async () => {
  await i18n.changeLanguage('en-US')
})
afterAll(async () => {
  await i18n.changeLanguage('zh-CN')
})
afterEach(cleanup)

describe('EmailItemBlock 徽章与处理方式', () => {
  for (const rowStyle of ['list', 'card'] as const) {
    test(`${rowStyle}：新报告的 badge_keys 按界面语言显示`, () => {
      render(
        <EmailItemBlock
          block={block({ badge_keys: ['replied', 'flagged', 'pinned'], ai_action: '需要回复' })}
          ctx={{ ...ctx, rowStyle }}
        />
      )
      expect(screen.getByText('Replied')).toBeTruthy()
      expect(screen.getByText('Flagged')).toBeTruthy()
      expect(screen.getByText('Pinned')).toBeTruthy()
      expect(screen.getByText(new RegExp(i18n.t('actionType.reply')))).toBeTruthy()
      expect(screen.queryByText(/需要回复/)).toBeNull()
    })
  }

  test('老报告只有中文 badges：同样翻成界面语言；没登记的值原样显示', () => {
    render(<EmailItemBlock block={block({ badges: ['已回复', '置顶', '自定义'] })} ctx={ctx} />)
    expect(screen.getByText('Replied')).toBeTruthy()
    expect(screen.getByText('Pinned')).toBeTruthy()
    expect(screen.getByText('自定义')).toBeTruthy()
  })
})
