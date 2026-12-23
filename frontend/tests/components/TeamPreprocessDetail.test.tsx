// @vitest-environment happy-dom
//
// task 08-27 P4a dogfood 批 — 预处理执行详情：labels_json 的详细过程要露出来。
//
// 🔴 `email:aiFields` 早就把整个 labels_json 当 `labels_raw` 送到前端了
// （src/electron/main/handlers/email.ts:684），组件此前只渲染三个 chip ⇒ owner
// 「只看到处理概要，看不到详细过程」。本文件钉两件事：
//   ① 满字段行：概括 / 判定理由 / 要点 / 建议操作 / 建议回复都渲染出来；
//   ② 缺字段行（老邮件 / 降级路径 / 形状异常）：空的节整节不渲染，且 DOM 里
//      不得出现 "undefined"。
// 变异验证目标：把 labelText 改成不判类型直接返回，缺字段那条必红。
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createElement } from 'react'

beforeAll(() => {
  if (!('ResizeObserver' in globalThis)) {
    ;(globalThis as { ResizeObserver?: unknown }).ResizeObserver = class {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    }
  }
})

vi.mock('@tanstack/react-router', () => ({
  useNavigate: () => vi.fn()
}))

const mockAiFields = vi.fn()
const mockLlmRun = vi.fn()
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ email: { aiFields: mockAiFields }, llm: { run: mockLlmRun } })
}))

import i18n from '@shared/i18n'
import { useToastStore } from '@shared/state/toast'
import type { AIFields, EnrichedEmailMeta, ReportListItem } from '@shared/api/types'
import {
  TeamPreprocessDetail,
  TeamReportDetail
} from '../../src/shared/components/agents/team/TeamRecordDetail'

await i18n.changeLanguage('zh-CN')

// 列表行只喂详情面的触发说明 + 三个 chip；其余 EmailMeta 列与本用例无关。
const EMAIL = {
  internal_id: 501,
  subject: 'W35 项目周报',
  sender: 'a@x.test',
  date_received: '2026-08-30T12:00:00+08:00',
  mailbox: '收件箱',
  is_read: true,
  is_flagged: false,
  lang: 'zh',
  ai_priority: 'critical',
  ai_action: '需要回复',
  ai_category: '👥 团队协作',
  attach_count: 0,
  is_important: true,
  processing_status: null,
  snippet: null,
  llm_status: 'completed'
} as unknown as EnrichedEmailMeta

function aiFields(labels: Record<string, unknown> | null): AIFields {
  return {
    internal_id: 501,
    processing_status: null,
    mailbox: '收件箱',
    is_read: true,
    is_flagged: false,
    ai_priority: 'critical',
    ai_action: '需要回复',
    ai_review_status: 'reviewed',
    sentiment: null,
    ai_model: 'claude-fable-5',
    labels_raw: labels,
    llm_status: 'completed',
    latency_ms: 3100,
    input_tokens: 1200,
    output_tokens: 300,
    retry_count: 0,
    last_error: null
  } as AIFields
}

function makeQcWrapper() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  return ({ children }: { children: React.ReactNode }) =>
    createElement(QueryClientProvider, { client: qc }, children)
}

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  cleanup()
})

describe('TeamPreprocessDetail — labels_json 详细过程', () => {
  test('满字段行：概括 / 判定理由 / 要点 / 建议操作 / 建议回复都在场', async () => {
    mockAiFields.mockResolvedValue(
      aiFields({
        ai_summary: '这封邮件要求本周五前确认迁移窗口。',
        urgency_reason: '窗口只剩两天，错过要等下个季度。',
        // 🔴 key_points 是 \n 分隔的一段文本（不是数组），行首带模型自己的项目符号。
        key_points: '• 周五前确认窗口\n• Alex 负责回滚脚本\n\n1. 影响两个区域',
        mail_actions: ['⭐ Starred', '🏷️ Tagged'],
        reply_suggestion_md: '收到，我周四给出确认。\n\n----\nBest,',
        category: '👥 团队协作'
      })
    )
    const { container } = render(<TeamPreprocessDetail email={EMAIL} />, {
      wrapper: makeQcWrapper()
    })
    await waitFor(() => expect(container.querySelector('[data-preprocess-labels]')).toBeTruthy())
    expect(screen.getByText('这封邮件要求本周五前确认迁移窗口。')).toBeTruthy()
    // owner 最想看的一条：为什么判成这个优先级。
    expect(screen.getByText('判定理由')).toBeTruthy()
    expect(screen.getByText('窗口只剩两天，错过要等下个季度。')).toBeTruthy()
    // 要点按行拆开，行首的 • / 1. 被剥掉（否则与列表点叠成「• •」），空行丢掉。
    const points = Array.from(container.querySelectorAll('[data-preprocess-labels] li')).map(
      (li) => li.textContent
    )
    expect(points).toEqual(['周五前确认窗口', 'Alex 负责回滚脚本', '影响两个区域'])
    // 建议动作按界面语言显示，不出现英文枚举原文。
    expect(screen.getByText('加星')).toBeTruthy()
    expect(screen.getByText('加标签')).toBeTruthy()
    expect(screen.queryByText('⭐ Starred')).toBeNull()
    expect(screen.getByText(/收到，我周四给出确认。/)).toBeTruthy()
  })

  test('recommended_actions 是对象数组：只认带 title 的条目，畸形项静默丢弃', async () => {
    mockAiFields.mockResolvedValue(
      aiFields({
        recommended_actions: [
          { id: 'create_draft', title: '起草回复', detail: '对方在等确认', confidence: 0.9 },
          { id: 'snooze_1h', confidence: 0.4 },
          'not-an-object'
        ]
      })
    )
    const { container } = render(<TeamPreprocessDetail email={EMAIL} />, {
      wrapper: makeQcWrapper()
    })
    await waitFor(() => expect(container.querySelector('[data-preprocess-labels]')).toBeTruthy())
    const items = Array.from(container.querySelectorAll('[data-preprocess-labels] li'))
    expect(items).toHaveLength(1)
    expect(items[0]?.textContent).toContain('起草回复')
    expect(items[0]?.textContent).toContain('对方在等确认')
  })

  // 🔴 生产库实测：最少的一行只有 action_type / priority / ai_summary / category 四个键；
  // 老邮件、降级路径、8000 字符截断都会让字段缺失或形状不对。
  test('缺字段 / 形状异常：空的节不渲染，DOM 里没有 undefined', async () => {
    mockAiFields.mockResolvedValue(
      aiFields({
        ai_summary: '只有概括的老邮件。',
        urgency_reason: '',
        key_points: '   \n  ',
        // 形状异常：schema 里是数组，这里给了字符串。
        mail_actions: '⭐ Starred',
        reply_suggestion_md: null
      })
    )
    const { container } = render(<TeamPreprocessDetail email={EMAIL} />, {
      wrapper: makeQcWrapper()
    })
    await waitFor(() => expect(screen.getByText('只有概括的老邮件。')).toBeTruthy())
    expect(screen.queryByText('判定理由')).toBeNull()
    expect(screen.queryByText('要点')).toBeNull()
    expect(screen.queryByText('建议操作')).toBeNull()
    expect(screen.queryByText('建议回复')).toBeNull()
    expect(container.querySelector('[data-preprocess-labels] li')).toBeNull()
    expect(container.textContent).not.toContain('undefined')
  })

  test('labels_raw 整个为 null（失败行）：labels 区整块不渲染', async () => {
    mockAiFields.mockResolvedValue({ ...aiFields(null), llm_status: 'failed' })
    const { container } = render(<TeamPreprocessDetail email={EMAIL} />, {
      wrapper: makeQcWrapper()
    })
    await waitFor(() => expect(screen.getByText('这一封没跑通')).toBeTruthy())
    expect(container.querySelector('[data-preprocess-labels]')).toBeNull()
    expect(container.textContent).not.toContain('undefined')
  })

  test('内置类别跟随界面语言，自定义类别原样显示', async () => {
    mockAiFields.mockResolvedValue(aiFields(null))
    await i18n.changeLanguage('en-US')
    try {
      const { rerender } = render(<TeamPreprocessDetail email={EMAIL} />, {
        wrapper: makeQcWrapper()
      })
      expect(screen.getByText('👥 Team')).toBeTruthy()
      expect(screen.queryByText('👥 团队协作')).toBeNull()
      rerender(<TeamPreprocessDetail email={{ ...EMAIL, ai_category: '🎯 我的分类' }} />)
      expect(screen.getByText('🎯 我的分类')).toBeTruthy()
    } finally {
      await i18n.changeLanguage('zh-CN')
    }
  })

  test('优先级和处理方式显示界面文字，不直出存储值', async () => {
    mockAiFields.mockResolvedValue(aiFields(null))
    const { unmount } = render(<TeamPreprocessDetail email={EMAIL} />, {
      wrapper: makeQcWrapper()
    })
    expect(screen.getByText('紧急')).toBeTruthy()
    expect(screen.queryByText('critical')).toBeNull()
    unmount()
    await i18n.changeLanguage('en-US')
    try {
      render(<TeamPreprocessDetail email={EMAIL} />, { wrapper: makeQcWrapper() })
      expect(screen.getByText('Critical')).toBeTruthy()
      expect(screen.getByText('Reply needed')).toBeTruthy()
      expect(screen.queryByText('需要回复')).toBeNull()
    } finally {
      await i18n.changeLanguage('zh-CN')
    }
  })
})

describe('失败原文收进「技术详情」，正文写人话', () => {
  const report = (over: Partial<ReportListItem>): ReportListItem =>
    ({
      id: 'r1',
      agent_id: 'daily',
      cadence: 'daily',
      report_date: '2026-12-10',
      headline: '标题',
      error: 'summarize_failed: 529 overloaded',
      ...over
    }) as ReportListItem

  test.each([
    ['failed', 'agents.reports.failedHint'],
    ['ready', 'agents.reports.degraded']
  ] as const)('报告 %s', (status, hintKey) => {
    render(<TeamReportDetail report={report({ status })} />)
    expect(screen.getByText(i18n.t(hintKey))).toBeTruthy()
    expect(screen.getByText(/529 overloaded/).closest('[inert]')).toBeTruthy()
  })
})

describe('TeamPreprocessDetail — 失败后「重试」', () => {
  const FAILED = { ...EMAIL, llm_status: 'failed' } as EnrichedEmailMeta
  const failed = { ...aiFields(null), llm_status: 'failed', last_error: 'E_TIMEOUT' } as AIFields
  const titles = (): (string | undefined)[] =>
    useToastStore.getState().items.map((item) => item.title)
  const retry = async (container: HTMLElement): Promise<HTMLElement> => {
    await waitFor(() => expect(container.querySelector('[data-preprocess-retry]')).toBeTruthy())
    return container.querySelector<HTMLElement>('[data-preprocess-retry]')!
  }

  beforeEach(() => useToastStore.getState().clear())

  test('点了才调用，进行中连点只发一次；成功后重读结果，按钮消失', async () => {
    mockAiFields.mockResolvedValue(failed)
    let finish = (): void => {}
    mockLlmRun.mockReturnValue(new Promise<void>((resolve) => (finish = resolve)))
    const { container } = render(<TeamPreprocessDetail email={FAILED} />, {
      wrapper: makeQcWrapper()
    })
    const button = await retry(container)
    expect(mockLlmRun).not.toHaveBeenCalled()
    fireEvent.click(button)
    await waitFor(() => expect(button.getAttribute('aria-busy')).toBe('true'))
    fireEvent.click(button)
    expect(mockLlmRun.mock.calls).toEqual([[501, { force: true }]])
    mockAiFields.mockResolvedValue(aiFields({ ai_summary: '重新分析出来的概括。' }))
    finish()
    await waitFor(() => expect(screen.getByText('重新分析出来的概括。')).toBeTruthy())
    expect(container.querySelector('[data-preprocess-retry]')).toBeNull()
    expect(titles()).toEqual([i18n.t('toolbarToast.llmOk')])
  })

  test('又失败了：说明没成，按钮还在，可以再试', async () => {
    mockAiFields.mockResolvedValue(failed)
    mockLlmRun.mockRejectedValue(new Error('down'))
    const { container } = render(<TeamPreprocessDetail email={FAILED} />, {
      wrapper: makeQcWrapper()
    })
    fireEvent.click(await retry(container))
    await waitFor(() => expect(titles()).toEqual([i18n.t('toolbarToast.llmFailGeneric')]))
    await waitFor(async () =>
      expect((await retry(container)).getAttribute('aria-busy')).not.toBe('true')
    )
  })

  test('跑通的那一封没有「重试」', async () => {
    mockAiFields.mockResolvedValue(aiFields({ ai_summary: '概括。' }))
    const { container } = render(<TeamPreprocessDetail email={EMAIL} />, {
      wrapper: makeQcWrapper()
    })
    await waitFor(() => expect(screen.getByText('概括。')).toBeTruthy())
    expect(container.querySelector('[data-preprocess-retry]')).toBeNull()
  })
})
