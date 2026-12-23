// @vitest-environment happy-dom
//
// 报告里的行动建议、KOS 上下文和认不出的块：不露内部说法，行动建议能交给通用 Agent。
import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

const mockPrefill = vi.fn()
vi.mock('@shared/state/ai-chat-panel', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/state/ai-chat-panel')>()),
  prefillChatPrompt: (text: string) => mockPrefill(text)
}))

import i18n from '@shared/i18n'
import type { ReportBlock } from '@shared/api/types'
import {
  ActionSuggestionBlock,
  KosContextBlock
} from '../../src/shared/components/agents/blocks/InsightBlocks'
import { UnknownBlock } from '../../src/shared/components/agents/blocks/TrendAndMiscBlocks'
import { validateReportBlocks } from '../../src/shared/api/reportBlocks'

await i18n.changeLanguage('zh-CN')

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('报告行动建议', () => {
  test('不写「v1」，说明要手动处理，并能把建议带进新对话', () => {
    render(
      <ActionSuggestionBlock
        block={{
          type: 'action_suggestion',
          id: 's1',
          title: '回复王总的报价邮件',
          detail: '对方周五前要答复',
          internal_ids: [1],
          action_type: 'reply',
          enabled: false
        }}
      />
    )
    expect(screen.queryByText(/v1/)).toBeNull()
    expect(screen.getByText(i18n.t('agents.block.manualAction'))).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: i18n.t('agents.block.handOff') }))
    expect(mockPrefill).toHaveBeenCalledTimes(1)
    const prompt = mockPrefill.mock.calls[0]?.[0] as string
    expect(prompt).toContain('回复王总的报价邮件')
    expect(prompt).toContain('对方周五前要答复')
  })
})

describe('KOS 上下文块', () => {
  test('不显示内部 slug', () => {
    render(
      <KosContextBlock
        block={{
          type: 'kos_context',
          entity_slug: 'person/wang-zong',
          title: '王总',
          snippet: '上次见面聊过报价',
          source: 'KOS'
        }}
      />
    )
    expect(screen.getByText('上次见面聊过报价')).toBeTruthy()
    expect(screen.queryByText('person/wang-zong')).toBeNull()
  })
})

describe('认不出的块', () => {
  test('说人话，块类型收进技术详情', () => {
    render(
      <UnknownBlock block={{ type: 'fancy_chart', title: '季度图' } as unknown as ReportBlock} />
    )
    expect(screen.getByText(i18n.t('agents.block.unknown'))).toBeTruthy()
    expect(screen.queryByText(/未知块/)).toBeNull()
    // 块类型只在默认收起的技术详情里。
    const toggle = screen.getByRole('button', { name: i18n.t('agents.reports.technicalDetails') })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.getByText(/fancy_chart/)).toBeTruthy()
  })

  test('内容不合格式的块：报告里写的标题照常显示，校验原文只在技术详情里', () => {
    const [titled, bare] = validateReportBlocks([
      { type: 'callout', tone: 'warn', title: '注意排期' },
      { type: 'timeline' }
    ])
    const { rerender } = render(<UnknownBlock block={titled} />)
    expect(screen.getByText('注意排期')).toBeTruthy()
    const outsideDetails = (): string => {
      const copy = document.body.cloneNode(true) as HTMLElement
      copy.querySelectorAll('[inert]').forEach((region) => region.remove())
      return copy.textContent ?? ''
    }
    expect(outsideDetails()).not.toMatch(/Invalid|expected/i)
    expect(screen.getByText(/type: callout/).textContent).toMatch(/Invalid|expected/i)

    rerender(<UnknownBlock block={bare} />)
    expect(outsideDetails()).not.toMatch(/Invalid|expected|timeline/i)
    expect(screen.getByText(/type: timeline/)).toBeTruthy()
  })
})
