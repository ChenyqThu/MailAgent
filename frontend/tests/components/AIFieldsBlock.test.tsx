// @vitest-environment happy-dom
//
// AI 分析卡片：失败 / 排队 / 没分析过各说各的，建议回复在应用内预填。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { setReplySuggestion, createDraft, backend } = vi.hoisted(() => ({
  setReplySuggestion: vi.fn(),
  createDraft: vi.fn(),
  backend: { kind: 'applescript' as string | null }
}))

vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ email: { setReplySuggestion, createDraft } })
}))
vi.mock('@shared/hooks/useMailBackendKind', () => ({ useMailBackendKind: () => backend.kind }))

import i18n from '@shared/i18n'
import { qk } from '@shared/lib/queryKeys'
import { __resetToastStore, useToastStore } from '@shared/state/toast'
import type { AIFields } from '@shared/api/types'
import { AIFieldsBlock } from '../../src/shared/components/ai/AIFieldsBlock'

await i18n.changeLanguage('zh-CN')

function fields(over: Partial<AIFields> = {}): AIFields {
  return {
    internal_id: 7,
    processing_status: null,
    mailbox: '收件箱',
    is_read: true,
    is_flagged: false,
    ai_priority: null,
    ai_action: null,
    ai_review_status: null,
    sentiment: null,
    ai_model: null,
    labels_raw: null,
    llm_status: null,
    last_error: null,
    ...over
  }
}

const WITH_REPLY = fields({
  llm_status: 'success',
  ai_review_status: 'reviewed',
  labels_raw: { ai_summary: '客户问排期', reply_suggestion_md: '周五前给您答复。' }
})

let qc: QueryClient

function show(
  f: AIFields,
  props: Partial<React.ComponentProps<typeof AIFieldsBlock>> = {}
): { onReply: ReturnType<typeof vi.fn>; onRerun: ReturnType<typeof vi.fn>; unmount: () => void } {
  const onReply = vi.fn()
  const onRerun = vi.fn()
  const { unmount } = render(
    <QueryClientProvider client={qc}>
      <AIFieldsBlock
        fields={f}
        internalId={f.internal_id}
        onRerun={onRerun}
        rerunPending={false}
        onReply={onReply}
        {...props}
      />
    </QueryClientProvider>
  )
  return { onReply, onRerun, unmount }
}

beforeEach(() => {
  vi.clearAllMocks()
  __resetToastStore()
  backend.kind = 'applescript'
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  setReplySuggestion.mockResolvedValue({})
  createDraft.mockResolvedValue({})
})
afterEach(cleanup)

describe('状态', () => {
  test('不再重试的失败：说明没能分析，可以重新分析，原始报错不进正文', () => {
    const { onRerun } = show(
      fields({ llm_status: 'gave_up', ai_review_status: 'pending', last_error: 'E_UPSTREAM 502' })
    )
    expect(screen.getByText('AI 没能分析这封邮件')).toBeTruthy()
    expect(screen.queryByText('正在分析…')).toBeNull()
    expect(screen.queryByText(/E_UPSTREAM/)).toBeNull()
    fireEvent.focus(screen.getByText('AI 没能分析这封邮件'))
    expect(document.querySelector('[role="tooltip"]')?.textContent).not.toContain('E_UPSTREAM')
    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain('AI 服务暂时不可用')
    expect(screen.getByRole('button', { name: '复制详情' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '重新分析' }))
    expect(onRerun).toHaveBeenCalledTimes(1)
  })

  test.each([
    ['Request timed out after 60s', '等太久没有回应'],
    ['429 Too Many Requests: rate limit exceeded', '额度'],
    ["This model's maximum context length is 128000 tokens", '太长'],
    ['401 Unauthorized: invalid api key', '设置'],
    ['email not synced to Notion yet (notion_page_id empty)', 'Notion']
  ])('失败原因按报错归类成看得懂的话：%s', (raw, expected) => {
    show(fields({ llm_status: 'gave_up', ai_review_status: 'pending', last_error: raw }))
    fireEvent.focus(screen.getByText('AI 没能分析这封邮件'))
    const tip = document.querySelector('[role="tooltip"]')?.textContent ?? ''
    expect(tip).toContain(expected)
    expect(tip).not.toContain(raw)
  })

  test('还会自动重试的失败', () => {
    show(fields({ llm_status: 'failed', ai_review_status: 'pending' }))
    expect(screen.getByText('分析失败，稍后会自动重试')).toBeTruthy()
    expect(screen.getByRole('button', { name: '重新分析' })).toBeTruthy()
  })

  test('排队中，以及刚点了重新分析', () => {
    const first = show(fields({ llm_status: 'pending', ai_review_status: 'pending' }))
    expect(screen.getByText('正在分析…')).toBeTruthy()
    first.unmount()
    show(fields({ llm_status: 'gave_up' }), { rerunPending: true })
    expect(screen.getByText('正在分析…')).toBeTruthy()
    expect(screen.queryByText('AI 没能分析这封邮件')).toBeNull()
  })

  test('没分析过：一行说明加「开始分析」，不是空卡片', () => {
    const { onRerun } = show(fields())
    expect(screen.getByText('还没有 AI 分析')).toBeTruthy()
    expect(screen.queryByText(/· 0/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '开始分析' }))
    expect(onRerun).toHaveBeenCalledTimes(1)
  })

  test('中文界面的标签和优先级都是中文', () => {
    show({ ...WITH_REPLY, ai_priority: 'urgent' })
    for (const text of ['摘要', '建议回复', '优先级', '较急', '已分析']) {
      expect(screen.getByText(text)).toBeTruthy()
    }
  })
})

describe('建议回复', () => {
  /** happy-dom 不排版：给正文一个内容高度，行高按 20px。 */
  function textHeight(px: number): void {
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(px)
    document.head.innerHTML = '<style>pre { line-height: 20px }</style>'
  }
  afterEach(() => {
    vi.restoreAllMocks()
    document.head.innerHTML = ''
  })
  const LONG = {
    ...WITH_REPLY,
    labels_raw: { reply_suggestion_md: '您好，\n\n周五前给您答复。\n\n如果着急请告诉我。\n谢谢' }
  }

  test('超过两行：先收起，三个按钮照样能用；点标题或点文字都能展开', async () => {
    textHeight(80)
    const { onReply } = show(LONG)
    const title = screen.getByRole('button', { name: '展开' })
    expect(title.getAttribute('aria-expanded')).toBe('false')
    const text = document.getElementById(title.getAttribute('aria-controls')!)!
      .firstElementChild as HTMLElement
    expect(text.className).toContain('line-clamp-2')
    // 两行里不浪费一行在空行上。
    expect(text.textContent).toBe('您好，\n周五前给您答复。\n如果着急请告诉我。\n谢谢')
    expect(screen.getByRole('button', { name: '复制' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '用此建议回复' }))
    await waitFor(() => expect(onReply).toHaveBeenCalledWith('reply'))

    fireEvent.click(text)
    expect(screen.getByRole('button', { name: '折叠' }).getAttribute('aria-expanded')).toBe('true')
    expect(text.className).not.toContain('line-clamp-2')
    expect(text.textContent).toContain('您好，\n\n周五前')
    fireEvent.click(screen.getByRole('button', { name: '折叠' }))
    fireEvent.click(screen.getByRole('button', { name: '展开' }))
    expect(screen.getByRole('button', { name: '折叠' })).toBeTruthy()
  })

  test('收起时点「编辑」：直接展开成输入框，编辑期间不能收起', () => {
    textHeight(80)
    show(LONG)
    fireEvent.click(screen.getByRole('button', { name: '编辑' }))
    expect(screen.getByRole('textbox')).toBeTruthy()
    expect((screen.getByRole('button', { name: '折叠' }) as HTMLButtonElement).disabled).toBe(true)
  })

  test('两行以内：直接全显示，没有展开按钮', () => {
    textHeight(40)
    show(WITH_REPLY)
    expect(screen.getByText('周五前给您答复。')).toBeTruthy()
    expect(screen.queryByRole('button', { name: '展开' })).toBeNull()
    expect(screen.queryByRole('button', { name: '折叠' })).toBeNull()
  })

  test('点「用此建议回复」直接打开应用内回复', async () => {
    const { onReply } = show(WITH_REPLY)
    fireEvent.click(screen.getByRole('button', { name: '用此建议回复' }))
    await waitFor(() => expect(onReply).toHaveBeenCalledWith('reply'))
    expect(setReplySuggestion).not.toHaveBeenCalled()
    expect(createDraft).not.toHaveBeenCalled()
  })

  test('改了没保存：先保存再打开，并丢掉按旧建议备好的回复', async () => {
    qc.setQueryData(qk.compose.planMode(7, 'reply'), { body: '旧' })
    const { onReply } = show(WITH_REPLY)
    fireEvent.click(screen.getByRole('button', { name: '编辑' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '周四给您。' } })
    fireEvent.click(screen.getByRole('button', { name: '用此建议回复' }))
    await waitFor(() => expect(onReply).toHaveBeenCalledWith('reply'))
    expect(setReplySuggestion).toHaveBeenCalledWith({ internalId: 7, body: '周四给您。' })
    expect(qc.getQueryData(qk.compose.planMode(7, 'reply'))).toBeUndefined()
  })

  test('保存失败：不打开回复，修改还在，再点会重新保存', async () => {
    setReplySuggestion.mockRejectedValueOnce(Object.assign(new Error('boom'), { code: 'E_X' }))
    const { onReply } = show(WITH_REPLY)
    fireEvent.click(screen.getByRole('button', { name: '编辑' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '周四给您。' } })
    fireEvent.click(screen.getByRole('button', { name: '用此建议回复' }))
    await waitFor(() => expect(useToastStore.getState().items).toHaveLength(1))
    const toast = useToastStore.getState().items[0]
    expect(toast.title).toBe('没能保存你对建议回复的修改')
    expect(toast.detail).not.toContain('E_X')
    expect(onReply).not.toHaveBeenCalled()
    expect((screen.getByRole('textbox') as HTMLTextAreaElement).value).toBe('周四给您。')

    fireEvent.click(screen.getByRole('button', { name: '用此建议回复' }))
    await waitFor(() => expect(onReply).toHaveBeenCalledTimes(1))
    expect(setReplySuggestion).toHaveBeenCalledTimes(2)
  })

  test('保存过自己的版本后重新分析，再取消编辑：换成新建议，不再标「已编辑」', async () => {
    const ui = (reply: string): React.ReactElement => (
      <QueryClientProvider client={qc}>
        <AIFieldsBlock
          fields={{ ...WITH_REPLY, labels_raw: { reply_suggestion_md: reply } }}
          internalId={7}
          onRerun={vi.fn()}
          rerunPending={false}
          onReply={vi.fn()}
        />
      </QueryClientProvider>
    )
    const { rerender } = render(ui('周五前给您答复。'))
    fireEvent.click(screen.getByRole('button', { name: '编辑' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '周四给您。' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() => expect(screen.queryByRole('textbox')).toBeNull())
    rerender(ui('周四给您。'))
    fireEvent.click(screen.getByRole('button', { name: '编辑' }))
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.getByText(/已编辑/)).toBeTruthy()

    rerender(ui('新的建议'))
    expect(screen.getByText('周四给您。')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '编辑' }))
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.getByText('新的建议')).toBeTruthy()
    expect(screen.queryByText(/已编辑/)).toBeNull()
  })

  test('保存期间换了邮件：不再打开回复', async () => {
    let release: () => void = () => {}
    setReplySuggestion.mockReturnValue(new Promise<void>((resolve) => (release = resolve)))
    const { onReply, unmount } = show(WITH_REPLY)
    fireEvent.click(screen.getByRole('button', { name: '编辑' }))
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '改' } })
    fireEvent.click(screen.getByRole('button', { name: '用此建议回复' }))
    unmount()
    release()
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(onReply).not.toHaveBeenCalled()
  })

  test('外部草稿收进「更多」，名字按邮件源说清去处', async () => {
    const first = show(WITH_REPLY)
    fireEvent.click(screen.getByRole('button', { name: '更多' }))
    expect(screen.getByRole('menuitem', { name: '在 Mail.app 中新建草稿' })).toBeTruthy()
    first.unmount()

    backend.kind = 'davmail'
    show(WITH_REPLY)
    fireEvent.click(screen.getByRole('button', { name: '更多' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '存到草稿箱' }))
    await waitFor(() =>
      expect(createDraft).toHaveBeenCalledWith({ internalId: 7, body: '周五前给您答复。' })
    )
    await waitFor(() => expect(useToastStore.getState().items[0]?.title).toBe('已存到草稿箱'))
  })
})
