// @vitest-environment happy-dom
//
// 外壳上的助手标记（阶段 1B 契约 7.2「外壳一处」、9.1 的 1B-6 外壳标记三条）。
// 决策查询走真的 useDecisionQueue（fetch 打桩），这样「和今天页共用一个查询键」测的是真实缓存；
// 派发查询和事项开关打桩；BotAvatar 换成空桩，这里不测头像本身。

import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import type { ReactNode } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import i18n from '../../../src/shared/i18n'
import { AssistantMark } from '@shared/agent-activity/AssistantMark'
import { SharedMotionContext, defaultMotionEnv } from '@shared/agent-activity/motion-env'
import { useDecisionQueue } from '@shared/decisions/useDecisionQueue'
import { qk } from '@shared/lib/queryKeys'
import type { DecisionListData } from '@shared/decisions/types'

import { answerDto, listData, reviewDto } from '../../shared/decisions/fixtures'

const navigateMock = vi.fn()
const matters = vi.hoisted(() => ({
  enabled: true,
  running: { data: undefined, isError: false, isLoading: true } as {
    data: { items: unknown[] } | undefined
    isError: boolean
    isLoading: boolean
  }
}))

vi.mock('@tanstack/react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@tanstack/react-router')>()),
  useNavigate: () => navigateMock
}))
vi.mock('@shared/components/matters/hooks', () => ({
  useMattersEnabled: () => matters.enabled,
  useRunningItemDispatches: () => matters.running
}))
vi.mock('@shared/bot-avatar/BotAvatar', () => ({
  BotAvatar: () => <span data-testid="bot" />
}))

import { ShellAssistantMark } from '@shared/components/layout/ShellAssistantMark'

await i18n.changeLanguage('zh-CN')

const fetchMock = vi.fn<typeof fetch>()

function decisionsResponse(data: DecisionListData): Response {
  return new Response(JSON.stringify({ status: 'success', data }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' }
  })
}

function respond(data: DecisionListData): void {
  fetchMock.mockImplementation(async () => decisionsResponse(data))
}

function setRunning(count: number): void {
  matters.running = {
    data: { items: Array.from({ length: count }, (_, i) => ({ id: i + 1 })) },
    isError: false,
    isLoading: false
  }
}

const live = defaultMotionEnv(false)

function renderWith(ui: ReactNode, env = live): { client: QueryClient } {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <SharedMotionContext.Provider value={env}>{ui}</SharedMotionContext.Provider>
    </QueryClientProvider>
  )
  return { client }
}

function shellButton(): HTMLElement {
  const el = document.querySelector<HTMLElement>('[data-shell-assistant-mark]')
  if (!el) throw new Error('外壳标记不在')
  return el
}

function shellRoot(): HTMLElement {
  return shellButton().querySelector<HTMLElement>('.aa-root')!
}

beforeEach(() => {
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
  navigateMock.mockReset()
  matters.enabled = true
  setRunning(0)
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('外壳标记的三种状态', () => {
  test('待决卡超过 99 张：旁边的数字封顶写 99+，无障碍名称仍是实数', async () => {
    const many = Array.from({ length: 100 }, (_, i) => ({ ...reviewDto, id: `proposal:${i + 1}` }))
    respond(listData(many))
    renderWith(<ShellAssistantMark />)
    await waitFor(() => expect(shellRoot().dataset.state).toBe('waiting'))
    expect(shellButton().textContent).toContain('99+')
    expect(shellButton().getAttribute('aria-label')).toContain('100 件事')
  })

  test('有待决卡：等我，旁边是数字，无障碍名称带数字；有执行中的派发也让位给等我', async () => {
    respond(listData([reviewDto, answerDto]))
    setRunning(1)
    renderWith(<ShellAssistantMark />)
    await waitFor(() => expect(shellRoot().dataset.state).toBe('waiting'))
    expect(shellButton().textContent).toContain('2')
    expect(screen.getByRole('button', { name: '2 件事等我处理 · 打开「今天」' })).toBe(
      shellButton()
    )
  })

  test('没有待决、有排队中或执行中的派发：执行中，不显示数字', async () => {
    respond(listData([]))
    setRunning(2)
    renderWith(<ShellAssistantMark />)
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    await waitFor(() => expect(shellRoot().dataset.state).toBe('running'))
    expect(shellButton().textContent).toBe('')
    expect(shellButton().getAttribute('aria-label')).toBe('助手正在执行 · 打开「今天」')
  })

  test('都没有：休息', async () => {
    respond(listData([]))
    renderWith(<ShellAssistantMark />)
    await waitFor(() => expect(fetchMock).toHaveBeenCalled())
    expect(shellRoot().dataset.state).toBe('resting')
    expect(shellButton().getAttribute('aria-label')).toBe('助手空闲 · 打开「今天」')
  })

  test('读取中按休息，不显示错误', () => {
    fetchMock.mockImplementation(() => new Promise<Response>(() => {}))
    matters.running = { data: undefined, isError: false, isLoading: true }
    renderWith(<ShellAssistantMark />)
    expect(shellRoot().dataset.state).toBe('resting')
    expect(shellButton().textContent).toBe('')
  })

  test('两个查询都读失败：按休息，不显示错误', async () => {
    fetchMock.mockImplementation(async () => new Response('boom', { status: 500 }))
    matters.running = { data: undefined, isError: true, isLoading: false }
    const { client } = renderWith(<ShellAssistantMark />)
    await waitFor(() => expect(client.getQueryState(qk.decisions.list({}))?.status).toBe('error'))
    expect(shellRoot().dataset.state).toBe('resting')
    expect(shellButton().textContent).toBe('')
  })
})

describe('外壳标记的交互和挂载条件', () => {
  test('点一下去「今天」页', async () => {
    respond(listData([]))
    renderWith(<ShellAssistantMark />)
    fireEvent.click(shellButton())
    expect(navigateMock).toHaveBeenCalledWith({ to: '/today' })
  })

  test('事项功能关闭：不显示，也不请求决策队列', async () => {
    matters.enabled = false
    respond(listData([reviewDto]))
    renderWith(<ShellAssistantMark />)
    expect(document.querySelector('[data-shell-assistant-mark]')).toBeNull()
    await act(async () => {})
    expect(fetchMock).not.toHaveBeenCalled()
  })

  test('待决数变化时焦点留在原处', async () => {
    respond(listData([reviewDto]))
    const { client } = renderWith(<ShellAssistantMark />)
    await waitFor(() => expect(shellRoot().dataset.state).toBe('waiting'))
    const other = document.createElement('button')
    document.body.appendChild(other)
    other.focus()
    respond(listData([reviewDto, answerDto]))
    await act(() => client.invalidateQueries({ queryKey: qk.decisions.all() }))
    await waitFor(() => expect(shellButton().getAttribute('aria-label')).toContain('2 件事'))
    expect(document.activeElement).toBe(other)
    other.remove()
  })
})

describe('循环和缓存', () => {
  test('外壳标记和任务行标记同时执行中：只有一个在循环；任务行离开后外壳接回', async () => {
    respond(listData([]))
    setRunning(1)
    function Page({ taskRow }: { taskRow: boolean }): React.JSX.Element {
      return (
        <>
          <ShellAssistantMark />
          {taskRow ? (
            <span data-testid="task-row">
              <AssistantMark state="running" size={16} />
            </span>
          ) : null}
        </>
      )
    }
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const wrap = (taskRow: boolean): React.JSX.Element => (
      <QueryClientProvider client={client}>
        <SharedMotionContext.Provider value={live}>
          <Page taskRow={taskRow} />
        </SharedMotionContext.Provider>
      </QueryClientProvider>
    )
    const { rerender } = render(wrap(false))
    await waitFor(() => expect(shellRoot().dataset.state).toBe('running'))
    expect(shellRoot().dataset.loop).toBe('true')

    rerender(wrap(true))
    const taskRoot = (): HTMLElement =>
      screen.getByTestId('task-row').querySelector<HTMLElement>('.aa-root')!
    const loops = (): number => document.querySelectorAll('.aa-root[data-loop="true"]').length
    expect(loops()).toBe(1)
    expect(taskRoot().dataset.loop).toBe('true')
    expect(shellRoot().dataset.loop).toBe('false')

    rerender(wrap(false))
    expect(shellRoot().dataset.loop).toBe('true')
  })

  test('减少动效：执行中也不循环', async () => {
    respond(listData([]))
    setRunning(1)
    renderWith(<ShellAssistantMark />, defaultMotionEnv(true))
    await waitFor(() => expect(shellRoot().dataset.state).toBe('running'))
    expect(shellRoot().dataset.loop).toBe('false')
    expect(shellRoot().dataset.reduced).toBe('true')
  })

  test('和「今天」页同时挂着：同一个查询键、一份缓存、一次请求', async () => {
    respond(listData([reviewDto]))
    function TodayProbe(): null {
      useDecisionQueue({})
      return null
    }
    const { client } = renderWith(
      <>
        <ShellAssistantMark />
        <TodayProbe />
      </>
    )
    await waitFor(() => expect(shellRoot().dataset.state).toBe('waiting'))
    const queries = client.getQueryCache().findAll({ queryKey: qk.decisions.all() })
    expect(queries.map((q) => q.queryKey)).toEqual([qk.decisions.list({})])
    expect(queries[0]?.getObserversCount()).toBe(2)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  test('外壳先挂、「今天」页后挂：仍只有一个 90 秒的轮询节奏', async () => {
    vi.useFakeTimers()
    try {
      const at: number[] = []
      const t0 = Date.now()
      fetchMock.mockImplementation(async () => {
        at.push(Math.round((Date.now() - t0) / 1000))
        return decisionsResponse(listData([]))
      })
      function TodayProbe(): null {
        useDecisionQueue({})
        return null
      }
      const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
      const page = (today: boolean): React.JSX.Element => (
        <QueryClientProvider client={client}>
          <ShellAssistantMark />
          {today ? <TodayProbe /> : null}
        </QueryClientProvider>
      )
      const { rerender } = render(page(false))
      await act(() => vi.advanceTimersByTimeAsync(45_000))
      rerender(page(true))
      await act(() => vi.advanceTimersByTimeAsync(360_000))
      // 0 秒外壳首次请求；45 秒「今天」页挂上时数据已过期，补一次；之后每 90 秒一次
      expect(at).toEqual([0, 45, 135, 225, 315, 405])
    } finally {
      vi.useRealTimers()
    }
  })
})
