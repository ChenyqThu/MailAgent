// @vitest-environment happy-dom
// 设置 → 事项 →「例行任务」（阶段 6 契约第 4 节、验收门 2）。

import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import type { ReportAgentConfig } from '@shared/api/types'
import type { Matter, MatterListResponse } from '@shared/api/types/matter'

const state = vi.hoisted(() => ({
  customAgentsEnabled: true,
  agents: [] as unknown[],
  agentsLoading: false,
  agentsError: false,
  mattersEnabled: true
}))
const agentsRefetch = vi.hoisted(() => vi.fn())
const list = vi.hoisted(() => vi.fn())
const apiAccess = vi.hoisted(() => [] as string[])
// 只认 list：组件碰别的方法（写请求）就记下来，并拿到 undefined
const api = vi.hoisted(
  () =>
    new Proxy(
      {},
      {
        get: (_target, prop) => {
          apiAccess.push(String(prop))
          return prop === 'list' ? list : undefined
        }
      }
    )
)
const navigate = vi.hoisted(() => vi.fn())
const navigateToAgentSettings = vi.hoisted(() => vi.fn())

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => navigate
}))
vi.mock('@shared/components/agents/hooks', () => ({
  useCustomAgentsEnabled: () => state.customAgentsEnabled,
  useReportConfig: () => ({
    agents: state.agents,
    isLoading: state.agentsLoading,
    isError: state.agentsError,
    refetch: agentsRefetch
  })
}))
vi.mock('@shared/components/agents/navigation', () => ({ navigateToAgentSettings }))
vi.mock('@shared/components/matters/hooks', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/components/matters/hooks')>()),
  useMattersApi: () => api,
  useMatterFlags: () => ({
    mattersEnabled: state.mattersEnabled,
    matterAgentEnabled: true,
    flagsPending: false,
    flagsError: false,
    refetchFlags: () => {}
  })
}))

import i18n from '@shared/i18n'
import { useMatterNavigation } from '@shared/components/matters/navigation'
import { RoutinesSection } from '@shared/components/settings/routines/RoutinesSection'

await i18n.changeLanguage('zh-CN')

const RULE = {
  freq: 'daily',
  interval: 1,
  weekdays: [],
  monthMode: 'date',
  monthDay: 1,
  ordinal: 1,
  weekday: 1,
  hour: 9,
  minute: 0,
  clamp: true
}
const scheduleEntry = (id: string, enabled = true): Record<string, unknown> => ({
  id,
  kind: 'schedule',
  enabled,
  rule: RULE,
  anchor: '2026-01-01',
  timezone: 'America/Los_Angeles'
})
const envelope = (...triggers: Record<string, unknown>[]): string =>
  JSON.stringify({ v: 2, triggers })

function agent(id: string, patch: Partial<ReportAgentConfig>): ReportAgentConfig {
  return {
    id,
    type: 'custom',
    enabled: true,
    title: `助手${id}`,
    trigger: null,
    ...patch
  } as ReportAgentConfig
}

let nextId = 1
function matter(publicId: string, patch: Partial<Matter>): Matter {
  return {
    id: nextId++,
    public_id: publicId,
    title: `事项${publicId}`,
    status: 'active',
    agent_enabled: 1,
    schedule_json: null,
    ...patch
  } as Matter
}

function page(items: Matter[], next: string | null = null): MatterListResponse {
  return { items, next_cursor: next }
}

function renderSection(): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={qc}>
      <RoutinesSection />
    </QueryClientProvider>
  )
}

const openButton = (name: string): HTMLElement =>
  screen.getByRole('button', { name: `打开 ${name}` })
/** Row 的结构：外层 > [名称和摘要、状态、按钮所在的 div] */
const rowText = (name: string): string =>
  openButton(name).parentElement?.parentElement?.textContent ?? ''

const fetchSpy = vi.fn()

beforeEach(() => {
  state.customAgentsEnabled = true
  state.agents = []
  state.agentsLoading = false
  state.agentsError = false
  state.mattersEnabled = true
  list.mockResolvedValue(page([]))
  vi.stubGlobal('fetch', fetchSpy)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  list.mockReset()
  agentsRefetch.mockReset()
  navigate.mockReset()
  navigateToAgentSettings.mockReset()
  fetchSpy.mockReset()
  apiAccess.length = 0
  useMatterNavigation.getState().clear()
})

describe('验收门 2', () => {
  test('每个带触发条件的助手、每件进行中且带非手动触发的事项恰有一行，状态和调度器一致，点击只跳转', async () => {
    state.agents = [
      // 进列表、生效中
      agent('A1', {
        trigger: { v: 2, triggers: [{ id: 'trg_a', enabled: true, kind: 'email_filter' }] }
      }),
      // 进列表：助手停用
      agent('A2', { enabled: false, trigger: { v: 1, kind: 'calendar_event_change' } }),
      // 进列表：触发条件全部停用
      agent('A3', {
        trigger: { v: 2, triggers: [{ id: 'trg_b', enabled: false, kind: 'email_filter' }] }
      }),
      // 不进列表：没有触发条件
      agent('A4', { trigger: null }),
      // 不进列表：不是自定义助手
      agent('A5', { type: 'report', trigger: { v: 1, kind: 'email_filter' } })
    ]
    list.mockImplementation(({ cursor }: { cursor?: string }) =>
      Promise.resolve(
        cursor === undefined
          ? page(
              [
                // 进列表、生效中
                matter('M1', { schedule_json: envelope(scheduleEntry('mtr_a')) }),
                // 进列表：agent_enabled 为假
                matter('M2', { agent_enabled: 0, schedule_json: envelope(scheduleEntry('mtr_b')) }),
                // 进列表：非手动触发全部停用（手动那条启用也不算）
                matter('M3', {
                  schedule_json: envelope(
                    { id: 'mtr_m', kind: 'manual', enabled: true },
                    scheduleEntry('mtr_c', false)
                  )
                }),
                // 不进列表：只有手动触发
                matter('M4', {
                  schedule_json: envelope({ id: 'mtr_m', kind: 'manual', enabled: true })
                }),
                // 不进列表：没有触发条件
                matter('M5', { schedule_json: null }),
                // 不进列表：已结束、已取消
                matter('M6', { status: 'done', schedule_json: envelope(scheduleEntry('mtr_d')) }),
                matter('M7', {
                  status: 'canceled',
                  schedule_json: envelope(scheduleEntry('mtr_e'))
                })
              ],
              'cursor-2'
            )
          : page([
              // 第二页：要自动取完才数得全
              matter('M8', {
                schedule_json: envelope({
                  id: 'mtr_f',
                  kind: 'condition',
                  enabled: true,
                  condition: 'health_down'
                })
              })
            ])
      )
    )
    renderSection()

    await screen.findByText('事项M8')
    expect(screen.getAllByRole('button', { name: /^打开 / })).toHaveLength(7)
    for (const name of ['助手A4', '助手A5', '事项M4', '事项M5', '事项M6', '事项M7']) {
      expect(screen.queryByText(name)).toBeNull()
    }
    const expected: Record<string, string> = {
      助手A1: '生效中',
      助手A2: '已停用',
      助手A3: '已停用',
      事项M1: '生效中',
      事项M2: '已停用',
      事项M3: '已停用',
      事项M8: '生效中'
    }
    for (const [name, status] of Object.entries(expected)) {
      expect(screen.getAllByText(name)).toHaveLength(1)
      expect(rowText(name)).toContain(status)
    }

    fireEvent.click(openButton('助手A2'))
    expect(navigateToAgentSettings).toHaveBeenCalledWith(navigate, 'A2')
    expect(useMatterNavigation.getState().targetPublicId).toBeNull()

    fireEvent.click(openButton('事项M8'))
    expect(useMatterNavigation.getState().targetPublicId).toBe('M8')
    expect(navigate).toHaveBeenCalledWith({ to: '/matters' })
    expect(navigateToAgentSettings).toHaveBeenCalledTimes(1)

    // 只读：事项接口只用到 list，没有任何直接的网络请求
    expect(new Set(apiAccess)).toEqual(new Set(['list']))
    expect(fetchSpy).not.toHaveBeenCalled()
  })
})

describe('排序和收起', () => {
  test('生效中在前，同状态内助手在前，再按名称', async () => {
    state.agents = [
      agent('Z', { trigger: { v: 1, kind: 'email_filter' } }),
      agent('Y', { enabled: false, trigger: { v: 1, kind: 'email_filter' } })
    ]
    list.mockResolvedValue(
      page([
        matter('B', { schedule_json: envelope(scheduleEntry('mtr_a')) }),
        matter('A', { schedule_json: envelope(scheduleEntry('mtr_a')) }),
        matter('C', { agent_enabled: 0, schedule_json: envelope(scheduleEntry('mtr_a')) })
      ])
    )
    renderSection()
    await screen.findByText('事项A')
    const names = screen
      .getAllByRole('button', { name: /^打开 / })
      .map((button) => button.getAttribute('aria-labelledby')?.split(' ')[1] ?? '')
      .map((id) => document.getElementById(id)?.textContent)
    expect(names).toEqual(['助手Z', '事项A', '事项B', '助手Y', '事项C'])
  })

  test('事项行超过 10 行时其余收起，按钮展开', async () => {
    list.mockResolvedValue(
      page(
        Array.from({ length: 12 }, (_, i) =>
          matter(`N${String(i).padStart(2, '0')}`, {
            schedule_json: envelope(scheduleEntry('mtr_a'))
          })
        )
      )
    )
    renderSection()
    await screen.findByText('事项N00')
    expect(screen.getAllByRole('button', { name: /^打开 / })).toHaveLength(10)
    expect(screen.queryByText('事项N10')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '展开其余 2 件事项' }))
    expect(screen.getAllByRole('button', { name: /^打开 / })).toHaveLength(12)
    expect(screen.getByText('事项N11')).toBeTruthy()
  })
})

describe('读取状态', () => {
  test('读取中写一行说明', async () => {
    list.mockReturnValue(new Promise(() => {}))
    renderSection()
    expect(await screen.findByText('正在读取例行任务…')).toBeTruthy()
    expect(screen.queryByText('没有会自己开跑的任务')).toBeNull()
  })

  test('助手读失败：只在那一类写读不到加重试，事项照常', async () => {
    state.agentsError = true
    list.mockResolvedValue(
      page([matter('M1', { schedule_json: envelope(scheduleEntry('mtr_a')) })])
    )
    renderSection()
    expect(await screen.findByText('事项M1')).toBeTruthy()
    expect(screen.getByText('自定义 Agent 读不到')).toBeTruthy()
    expect(screen.queryByText('事项读不到')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    expect(agentsRefetch).toHaveBeenCalledTimes(1)
  })

  test('事项读失败：只在那一类写读不到加重试，助手照常；重试后恢复', async () => {
    state.agents = [agent('A1', { trigger: { v: 1, kind: 'email_filter' } })]
    list
      .mockRejectedValueOnce(new Error('boom'))
      .mockResolvedValue(page([matter('M1', { schedule_json: envelope(scheduleEntry('mtr_a')) })]))
    renderSection()
    expect(await screen.findByText('事项读不到')).toBeTruthy()
    expect(screen.getByText('助手A1')).toBeTruthy()
    expect(screen.queryByText('自定义 Agent 读不到')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    expect(await screen.findByText('事项M1')).toBeTruthy()
    await waitFor(() => expect(screen.queryByText('事项读不到')).toBeNull())
  })

  test('都没有时写没有会自己开跑的任务', async () => {
    state.agents = [agent('A4', { trigger: null })]
    list.mockResolvedValue(page([matter('M4', { schedule_json: null })]))
    renderSection()
    expect(await screen.findByText('没有会自己开跑的任务')).toBeTruthy()
  })

  test('总开关关着的那一类不列，事项关着时不发请求', async () => {
    state.customAgentsEnabled = false
    state.mattersEnabled = false
    state.agents = [agent('A1', { trigger: { v: 1, kind: 'email_filter' } })]
    renderSection()
    expect(await screen.findByText('没有会自己开跑的任务')).toBeTruthy()
    expect(screen.queryByText('助手A1')).toBeNull()
    expect(list).not.toHaveBeenCalled()
  })
})

describe('不可信文本', () => {
  test('名称里的 Markdown、链接和标签按字面显示', async () => {
    const title = '**粗体** [链接](https://example.test) <img src=x onerror=alert(1)>'
    state.agents = [agent('A1', { title, trigger: { v: 1, kind: 'email_filter' } })]
    renderSection()
    expect(await screen.findByText(title)).toBeTruthy()
    expect(document.querySelector('img')).toBeNull()
    expect(document.querySelector('a')).toBeNull()
  })
})

describe('只读', () => {
  test('模块源码里没有写请求', () => {
    const dir = join(__dirname, '../../../src/shared/components/settings/routines')
    const files = readdirSync(dir)
    expect(files.length).toBeGreaterThan(0)
    for (const file of files) {
      const source = readFileSync(join(dir, file), 'utf8')
      expect(source, file).not.toMatch(
        /useMutation|\bfetch\(|method:|\.(post|put|patch|delete|update|create|remove|archive)\w*\(/
      )
    }
  })
})
