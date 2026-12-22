// 牌面「打开」的落点（阶段 1B 契约 2.6）。批准类卡片只打开会话页，不发任何请求（S2）。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { useMatterNavigation } from '@shared/components/matters/navigation'
import {
  openDecisionTarget,
  type DecisionOpenPage
} from '@shared/components/matters/decisions/openDecisionTarget'
import { toDecisionCard } from '@shared/decisions/toDecisionCard'
import type { DecisionItemDto } from '@shared/decisions/types'
import i18n from '@shared/i18n'
import { useAIChatPanel } from '@shared/state/ai-chat-panel'
import { useToastStore } from '@shared/state/toast'

import {
  answerDto,
  approveChatDto,
  approveRunDto,
  reminderDto,
  reviewDto
} from '../../../shared/decisions/fixtures'

await i18n.changeLanguage('zh-CN')

const fetchMock = vi.fn<typeof fetch>()

function today() {
  return { kind: 'today' as const, navigate: vi.fn() }
}

function matterPage() {
  return {
    kind: 'matter' as const,
    navigate: vi.fn(),
    openReview: vi.fn(),
    revealItem: vi.fn()
  }
}

function open(dto: DecisionItemDto, page: DecisionOpenPage): void {
  openDecisionTarget(toDecisionCard(dto, i18n.t), page)
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  useToastStore.setState({ items: [] })
  useAIChatPanel.setState({ pendingAgentSessionId: null })
  useMatterNavigation.getState().clear()
})
afterEach(() => vi.unstubAllGlobals())

describe('批准类卡片', () => {
  test.each([
    ['智能体运行', approveRunDto, 88],
    ['手动聊天', approveChatDto, 64]
  ])('%s：打开会话页，没有任何网络请求', (_label, dto, sessionId) => {
    for (const page of [today(), matterPage()]) {
      useAIChatPanel.setState({ pendingAgentSessionId: null })
      open(dto, page)
      expect(useAIChatPanel.getState().pendingAgentSessionId).toBe(sessionId)
      expect(page.navigate).toHaveBeenCalledExactlyOnceWith('/sessions')
    }
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test('没有 session_id：只出提示，不跳转', () => {
    const page = today()
    const dto: DecisionItemDto = {
      ...approveRunDto,
      answer_via: { ...approveRunDto.answer_via, session_id: null }
    }
    open(dto, page)
    expect(page.navigate).not.toHaveBeenCalled()
    expect(useAIChatPanel.getState().pendingAgentSessionId).toBeNull()
    expect(useToastStore.getState().items.map((t) => t.title)).toEqual([
      '这次运行没有会话记录，打不开审批卡'
    ])
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('「今天」页', () => {
  test('提案：跳到事项页并带上要审阅的提案', () => {
    const page = today()
    open(reviewDto, page)
    expect(useMatterNavigation.getState()).toMatchObject({
      targetPublicId: 'MAT-0012',
      reviewUpdateId: 41
    })
    expect(page.navigate).toHaveBeenCalledExactlyOnceWith('/matters')

    // 事项页接住以后清掉，下一次打开不会再带着它
    useMatterNavigation.getState().clear()
    expect(useMatterNavigation.getState()).toMatchObject({
      targetPublicId: null,
      reviewUpdateId: null
    })
  })

  test.each([
    ['提醒', reminderDto, 'MAT-0031'],
    ['派发', answerDto, 'MAT-0044']
  ])('%s：跳到事项页，不带提案', (_label, dto, pid) => {
    const page = today()
    open(dto, page)
    expect(useMatterNavigation.getState()).toMatchObject({
      targetPublicId: pid,
      reviewUpdateId: null
    })
    expect(page.navigate).toHaveBeenCalledExactlyOnceWith('/matters')
  })

  test('派发：带上那条任务的编号，事项页据此展开它', () => {
    open(answerDto, today())
    expect(useMatterNavigation.getState().itemId).toBe(12)
  })
})

describe('事项页', () => {
  test('提案：打开审阅弹窗，不跳转', () => {
    const page = matterPage()
    open(reviewDto, page)
    expect(page.openReview).toHaveBeenCalledExactlyOnceWith(41)
    expect(page.navigate).not.toHaveBeenCalled()
    expect(useMatterNavigation.getState().targetPublicId).toBeNull()
  })

  test('派发：滚动到这条行动项', () => {
    const page = matterPage()
    open(answerDto, page)
    expect(page.revealItem).toHaveBeenCalledExactlyOnceWith(12)
    expect(page.navigate).not.toHaveBeenCalled()
  })

  test('提醒：不动', () => {
    const page = matterPage()
    open(reminderDto, page)
    expect(page.navigate).not.toHaveBeenCalled()
    expect(page.openReview).not.toHaveBeenCalled()
    expect(page.revealItem).not.toHaveBeenCalled()
  })
})
