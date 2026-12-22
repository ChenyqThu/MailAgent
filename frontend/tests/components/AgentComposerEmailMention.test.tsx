// @vitest-environment happy-dom
//
// Agent 输入框的 @ 邮件：搜索出错要说「没能搜索」并能重试，不能落成「没有匹配」（别的组有结果时
// 也一样）；刚点进「邮件」分类时列出当前打开的那封和最近几封，并说明怎么搜全部邮件。

import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { useAui } from '@assistant-ui/react'

import type { EmailDetail, EmailMeta, ReportAgentConfig, SearchResult } from '@shared/api/types'
import { makeMailApi } from '@shared/api/factory'
import i18n from '@shared/i18n'
import { useActiveEmail } from '@shared/state/active-email'
import { useShowSideEmail } from '@shared/state/side-email'

const agentState = vi.hoisted(() => ({ agents: [] as ReportAgentConfig[] }))
vi.mock('@shared/components/agents/hooks', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useReportConfig: () => ({ agents: agentState.agents, isLoading: false }),
  useCustomAgentsEnabled: () => true,
  useCustomAgentCallEnabled: () => true
}))
vi.mock('@shared/components/email/TranslatedBody', () => ({
  TranslatedBody: ({ text }: { text: string }) => <div>{text}</div>
}))

import { AiSdkRuntimeProvider } from '@shared/assistant/runtime/AiSdkRuntimeProvider'
import { ChatComposerControlsProvider } from '@shared/assistant/components/composerControls'
import type { ChatComposerControls } from '@shared/assistant/components/composerControlsContext'
import { AgentComposer } from '@shared/components/agents/AgentComposer'

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN')
  for (const name of ['ResizeObserver', 'IntersectionObserver'] as const) {
    if (!(name in globalThis)) {
      ;(globalThis as Record<string, unknown>)[name] = class {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
        takeRecords(): [] {
          return []
        }
      }
    }
  }
  if (!Element.prototype.scrollIntoView) Element.prototype.scrollIntoView = (): void => {}
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  agentState.agents = []
  useActiveEmail.setState({ activeInternalId: null })
})

const controls: ChatComposerControls = {
  model: null,
  availableModels: [],
  onModelChange: vi.fn(),
  modelPickerDisabled: false,
  mentions: [],
  onAddMention: vi.fn(),
  onRemoveMention: vi.fn(),
  agentMentions: [],
  onAddAgentMention: vi.fn(),
  onRemoveAgentMention: vi.fn(),
  attachments: [],
  onAddAttachment: vi.fn(),
  onRemoveAttachment: vi.fn()
}

let aui: ReturnType<typeof useAui> | null = null
function AuiProbe(): null {
  aui = useAui()
  return null
}

function mount(): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  render(
    <QueryClientProvider client={qc}>
      <ChatComposerControlsProvider value={controls}>
        <AiSdkRuntimeProvider gatewayBaseUrl="http://127.0.0.1:1" sessionId={7}>
          <AuiProbe />
          <AgentComposer />
        </AiSdkRuntimeProvider>
      </ChatComposerControlsProvider>
    </QueryClientProvider>
  )
}

function row(id: number, subject: string): EmailMeta {
  return { internal_id: id, subject, sender: 'a@x.com', mailbox: 'INBOX' } as EmailMeta
}

describe('@ 邮件', () => {
  test('点进「邮件」分类：当前打开的那封排在最前，后面是最近几封，并说明怎么搜全部', async () => {
    const api = makeMailApi()
    vi.spyOn(api.email, 'list').mockResolvedValue([row(1, '最近一封'), row(99, '正在看的这封')])
    vi.spyOn(api.email, 'get').mockResolvedValue(row(99, '正在看的这封') as unknown as EmailDetail)
    useActiveEmail.setState({ activeInternalId: 99 })
    mount()

    act(() => aui!.composer().setText('@'))
    fireEvent.click(await screen.findByText(i18n.t('agentView.mention.emails')))

    await screen.findByText('最近一封')
    const labels = ['正在看的这封', '最近一封'].map((s) => screen.getByText(s))
    expect(screen.getAllByText('正在看的这封')).toHaveLength(1)
    expect(labels[0]!.compareDocumentPosition(labels[1]!) & Node.DOCUMENT_POSITION_FOLLOWING).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    )
    expect(screen.getByText(i18n.t('agentView.mention.emailHint'))).toBeTruthy()
    expect(screen.queryByText(i18n.t('agentView.mention.empty'))).toBeNull()
  })

  test('今日页侧边开着信：排在最前的是侧边里那封，不是邮件页选中的', async () => {
    const api = makeMailApi()
    vi.spyOn(api.email, 'list').mockResolvedValue([row(1, '最近一封')])
    const get = vi
      .spyOn(api.email, 'get')
      .mockImplementation(async (id) => row(id, `第 ${id} 封`) as unknown as EmailDetail)
    useActiveEmail.setState({ activeInternalId: 99 })
    const side = renderHook(() => useShowSideEmail(77))
    mount()

    act(() => aui!.composer().setText('@'))
    fireEvent.click(await screen.findByText(i18n.t('agentView.mention.emails')))

    await screen.findByText('第 77 封')
    expect(screen.queryByText('第 99 封')).toBeNull()
    expect(get).toHaveBeenCalledWith(77)
    side.unmount()
  })

  test('邮件搜索出错、Agent 有结果：照样说没能搜索邮件，重试后出结果', async () => {
    agentState.agents = [
      {
        id: 'custom-foo-12345678',
        type: 'custom',
        enabled: true,
        title: 'Foo Helper'
      } as ReportAgentConfig
    ]
    const api = makeMailApi()
    const search = vi
      .spyOn(api.email, 'search')
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({
        items: [{ ...row(5, 'Foo 季度报告'), rank: 1 }]
      } as unknown as SearchResult)
    mount()

    act(() => aui!.composer().setText('@foo'))
    await screen.findByText('Foo Helper')
    const failed = i18n.t('agentView.mention.failed', { group: i18n.t('agentView.mention.emails') })
    await screen.findByText(failed)

    fireEvent.click(screen.getByRole('button', { name: i18n.t('common.retry') }))
    await screen.findByText('Foo 季度报告')
    expect(search).toHaveBeenCalledTimes(2)
    await waitFor(() => expect(screen.queryByText(failed)).toBeNull())
  })
})
