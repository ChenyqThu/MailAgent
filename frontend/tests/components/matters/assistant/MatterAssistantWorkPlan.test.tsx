// @vitest-environment happy-dom
//
// 事项页「助手正在做」里的计划：模型文字只当纯文本、排队说明、实时观看的小卡（阶段 3 契约 11、12.6）。

import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

const mocks = vi.hoisted(() => ({
  ipc: true,
  openBrowserTab: vi.fn(),
  tryInvokeIpc: vi.fn(() => Promise.resolve(true))
}))
vi.mock('@shared/ipc/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/ipc/client')>()),
  canInvokeElectronIpc: () => mocks.ipc,
  tryInvokeIpc: mocks.tryInvokeIpc
}))
vi.mock('@shared/state/tab-workspace-bridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/state/tab-workspace-bridge')>()),
  openBrowserTab: mocks.openBrowserTab
}))

import { SharedMotionContext, defaultMotionEnv } from '@shared/agent-activity/motion-env'
import { MatterAssistantWork } from '@shared/components/matters/assistant/MatterAssistantWork'
import {
  snapshotToEntry,
  type MatterRunStepsEntry
} from '@shared/components/matters/steps/runSteps'
import { COMPUTER_USE_IPC, IDLE_COMPUTER_USE_ACTIVITY } from '@shared/computerUseOverlayContract'
import i18n from '@shared/i18n'
import { useManagedBrowserUi } from '@shared/state/managed-browser-ui'
import type { MatterRunStepsSnapshotDto } from '@shared/types/openapi.gen'

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN')
})

beforeEach(() => {
  mocks.ipc = true
  mocks.openBrowserTab.mockReset()
  mocks.tryInvokeIpc.mockClear()
  useManagedBrowserUi.setState({ activity: IDLE_COMPUTER_USE_ACTIVITY })
})

afterEach(() => {
  cleanup()
})

const T0 = 1_000_000

function entryOf(patch: Partial<MatterRunStepsSnapshotDto> = {}): MatterRunStepsEntry {
  return snapshotToEntry(
    {
      run_id: 'job:31',
      job_id: 31,
      dispatch_id: 5,
      item_id: 12,
      dispatch_state: 'running',
      outcome: 'running',
      started_at_ms: T0,
      seq: 3,
      steps: [],
      ...patch
    },
    i18n.t.bind(i18n)
  )
}

function renderWork(entry: MatterRunStepsEntry, reduced = false): ReturnType<typeof render> {
  return render(
    <SharedMotionContext.Provider value={defaultMotionEnv(reduced)}>
      <MatterAssistantWork
        entries={[entry]}
        itemTitles={new Map([[12, '推进联调']])}
        onGoAnswer={() => {}}
      />
    </SharedMotionContext.Provider>
  )
}

const liveEntry = (): MatterRunStepsEntry =>
  entryOf({
    steps: [
      {
        call_id: 'c1',
        tool_name: 'computer_use_run',
        caption: null,
        state: 'running',
        started_at_ms: T0,
        duration_ms: null,
        step_id: 'p1',
        live: 'computer'
      }
    ],
    plan_steps: [{ step_id: 'p1', title: '操作电脑', status: 'running' }]
  })

describe('模型文字只当纯文本', () => {
  test('计划目标、步骤标题、备注里的链接、图片、粗体标记原样显示，不生成元素', () => {
    const goal =
      '看 <a href="https://example.test/x">这里</a> ![](https://example.test/p.png) **粗体**'
    const title =
      '<a href="https://example.test/y">查报价</a> **加粗** ![](https://example.test/q.png)'
    const note = '<a href="https://example.test/z">没权限</a> ![](https://example.test/r.png)'
    renderWork(
      entryOf({
        plan_goal: goal,
        plan_steps: [
          { step_id: 'p1', title, status: 'stopped', note },
          { step_id: 'p2', title: '后一步', status: 'pending' }
        ]
      })
    )
    const section = screen.getByTestId('matter-assistant-work')
    expect(section.querySelector('a')).toBeNull()
    expect(section.querySelector('img')).toBeNull()
    expect(section.querySelector('strong, b')).toBeNull()
    expect(section.querySelector('[data-plan-goal]')!.textContent).toBe(goal)
    expect(within(section).getByText(title)).toBeTruthy()
    expect(section.textContent).toContain(note)
  })
})

describe('排队说明', () => {
  test('排队中且在等同一事项：显示那一句', () => {
    renderWork(entryOf({ dispatch_state: 'queued', outcome: 'queued', waiting_on: 'same_matter' }))
    expect(screen.getByText(i18n.t('assistant.task.waitingSameMatter'))).toBeTruthy()
  })

  test('排队中但没有在等：不显示；已经开始跑的也不显示', () => {
    const { rerender } = renderWork(entryOf({ dispatch_state: 'queued', outcome: 'queued' }))
    expect(document.querySelector('[data-waiting-on]')).toBeNull()
    rerender(
      <MatterAssistantWork
        entries={[entryOf({ waiting_on: 'same_matter' })]}
        itemTitles={new Map()}
        onGoAnswer={() => {}}
      />
    )
    expect(document.querySelector('[data-waiting-on]')).toBeNull()
  })

  test('中英文都有文案，且不用第二人称', async () => {
    const zh = i18n.t('assistant.task.waitingSameMatter')
    await i18n.changeLanguage('en-US')
    const en = i18n.t('assistant.task.waitingSameMatter')
    await i18n.changeLanguage('zh-CN')
    expect(zh).not.toContain('你')
    expect(zh).not.toBe('assistant.task.waitingSameMatter')
    expect(en).not.toBe('assistant.task.waitingSameMatter')
    expect(en).not.toMatch(/\byou\b/i)
  })
})

describe('等回答的计划', () => {
  test('有计划时不收起，等我的那一步露出来', () => {
    renderWork(
      entryOf({
        dispatch_state: 'awaiting_input',
        outcome: 'awaiting_input',
        plan_steps: [
          { step_id: 'p1', title: '查报价', status: 'done' },
          { step_id: 'p2', title: '问一句', status: 'needs-me' }
        ]
      })
    )
    expect(document.querySelector('[data-run-summary]')).toBeNull()
    expect(document.querySelector('[data-step-id="p2"]')!.getAttribute('data-step-status')).toBe(
      'needs-me'
    )
  })
})

describe('实时观看', () => {
  const peek = (): Element | null => document.querySelector('[data-live-activity-peek]')
  const trigger = (): HTMLElement =>
    document.querySelector<HTMLElement>('[data-live-peek-trigger]')!

  test('桌面表面：点按钮弹出小卡，显示动作、目标、第几步；再点收起；不抢焦点', async () => {
    useManagedBrowserUi.setState({
      activity: {
        ...IDLE_COMPUTER_USE_ACTIVITY,
        active: true,
        runId: 'r1',
        surface: 'desktop',
        actionLabel: '点击',
        currentTarget: '<b>保存</b>',
        stepCount: 3
      }
    })
    renderWork(liveEntry())
    const btn = trigger()
    btn.focus()
    fireEvent.click(btn)
    await waitFor(() => expect(peek()).not.toBeNull())
    const detail = peek()!.querySelector('[data-peek-detail]')!
    expect(detail.textContent).toBe('点击 · <b>保存</b> · 第 3 步')
    expect(peek()!.querySelector('b')).toBeNull()
    expect(document.activeElement).toBe(btn)
    expect(mocks.openBrowserTab).not.toHaveBeenCalled()
    fireEvent.click(trigger())
    await waitFor(() => expect(peek()).toBeNull())
  })

  test('两个计划步骤都带实时观看：只在被点的那一步下面出现一张小卡', async () => {
    useManagedBrowserUi.setState({
      activity: { ...IDLE_COMPUTER_USE_ACTIVITY, active: true, runId: 'r1', surface: 'desktop' }
    })
    const mk = (id: string, step: string): MatterRunStepsSnapshotDto['steps'][number] => ({
      call_id: id,
      tool_name: 'computer_use_run',
      caption: null,
      state: 'running',
      started_at_ms: T0,
      duration_ms: null,
      step_id: step,
      live: 'computer'
    })
    renderWork(
      entryOf({
        steps: [mk('c1', 'p1'), mk('c2', 'p2')],
        plan_steps: [
          { step_id: 'p1', title: '一', status: 'running' },
          { step_id: 'p2', title: '二', status: 'running' }
        ]
      })
    )
    const triggers = document.querySelectorAll<HTMLElement>('[data-live-peek-trigger]')
    expect(triggers).toHaveLength(2)
    fireEvent.click(triggers[1]!)
    await waitFor(() =>
      expect(document.querySelectorAll('[data-live-activity-peek]')).toHaveLength(1)
    )
    expect(document.querySelector('[data-step-id="p2"] [data-live-activity-peek]')).not.toBeNull()
    expect(document.querySelector('[data-step-id="p1"] [data-live-activity-peek]')).toBeNull()
  })

  test('活动结束后小卡收起，下一次电脑操作开始时不会自己冒出来', async () => {
    const desktop = {
      ...IDLE_COMPUTER_USE_ACTIVITY,
      active: true,
      runId: 'r1',
      surface: 'desktop' as const
    }
    useManagedBrowserUi.setState({ activity: desktop })
    renderWork(liveEntry())
    fireEvent.click(trigger())
    await waitFor(() => expect(peek()).not.toBeNull())
    act(() => useManagedBrowserUi.setState({ activity: IDLE_COMPUTER_USE_ACTIVITY }))
    await waitFor(() => expect(peek()).toBeNull())
    act(() => useManagedBrowserUi.setState({ activity: { ...desktop, runId: 'r2' } }))
    await new Promise((r) => setTimeout(r, 50))
    expect(peek()).toBeNull()
    fireEvent.click(trigger())
    await waitFor(() => expect(peek()).not.toBeNull())
  })

  test('小卡里的「停止」走停止电脑操作的通道', async () => {
    useManagedBrowserUi.setState({
      activity: { ...IDLE_COMPUTER_USE_ACTIVITY, active: true, runId: 'r1', surface: 'desktop' }
    })
    renderWork(liveEntry())
    fireEvent.click(trigger())
    const stop = await waitFor(() => {
      const el = document.querySelector<HTMLButtonElement>('[data-peek-stop]')
      expect(el).not.toBeNull()
      return el!
    })
    fireEvent.click(stop)
    expect(mocks.tryInvokeIpc).toHaveBeenCalledWith(COMPUTER_USE_IPC.stopActive)
    await waitFor(() => expect(stop.disabled).toBe(true))
  })

  test('活动结束后小卡自己收起', async () => {
    useManagedBrowserUi.setState({
      activity: { ...IDLE_COMPUTER_USE_ACTIVITY, active: true, runId: 'r1', surface: 'desktop' }
    })
    renderWork(liveEntry())
    fireEvent.click(trigger())
    await waitFor(() => expect(peek()).not.toBeNull())
    act(() => useManagedBrowserUi.setState({ activity: IDLE_COMPUTER_USE_ACTIVITY }))
    await waitFor(() => expect(peek()).toBeNull())
  })

  test('浏览器表面：直接打开内置浏览器，不弹小卡', () => {
    useManagedBrowserUi.setState({
      activity: { ...IDLE_COMPUTER_USE_ACTIVITY, active: true, runId: 'r1', surface: 'browser' }
    })
    renderWork(liveEntry())
    fireEvent.click(trigger())
    expect(mocks.openBrowserTab).toHaveBeenCalledTimes(1)
    expect(peek()).toBeNull()
  })

  test('已经结束：点了不做事', () => {
    renderWork(liveEntry())
    fireEvent.click(trigger())
    expect(mocks.openBrowserTab).not.toHaveBeenCalled()
    expect(peek()).toBeNull()
  })

  test('网页版：电脑类调用没有入口，浏览器类点了直接打开内置浏览器', () => {
    mocks.ipc = false
    const base = liveEntry()
    const noComputer = entryOf({
      steps: [
        {
          call_id: 'c1',
          tool_name: 'computer_use_run',
          caption: null,
          state: 'running',
          started_at_ms: T0,
          duration_ms: null,
          step_id: 'p1',
          live: 'computer'
        }
      ],
      plan_steps: [{ step_id: 'p1', title: '操作电脑', status: 'running' }]
    })
    expect(base.run.steps[0]!.calls[0]!.live).toBeUndefined()
    renderWork(noComputer)
    expect(trigger()).toBeNull()
    cleanup()

    const browser = entryOf({
      steps: [
        {
          call_id: 'c2',
          tool_name: 'browser_use_run',
          caption: null,
          state: 'running',
          started_at_ms: T0,
          duration_ms: null,
          step_id: 'p1',
          live: 'browser'
        }
      ],
      plan_steps: [{ step_id: 'p1', title: '开网页', status: 'running' }]
    })
    renderWork(browser)
    fireEvent.click(trigger())
    expect(mocks.openBrowserTab).toHaveBeenCalledTimes(1)
  })

  test('减少动效：小卡直接出现，内容和按钮都在', async () => {
    useManagedBrowserUi.setState({
      activity: {
        ...IDLE_COMPUTER_USE_ACTIVITY,
        active: true,
        runId: 'r1',
        surface: 'desktop',
        stepCount: 2
      }
    })
    renderWork(liveEntry(), true)
    fireEvent.click(trigger())
    await waitFor(() => expect(peek()).not.toBeNull())
    expect(peek()!.textContent).toContain('第 2 步')
    expect(peek()!.querySelector('[data-peek-stop]')).not.toBeNull()
  })
})

describe('进行中的计划步骤那一行', () => {
  test('显示最近一次调用的工作说明，纯文本', () => {
    const text = '<a href="https://example.test/x">合同</a> **粗**'
    renderWork(
      entryOf({
        steps: [
          {
            call_id: 'c1',
            tool_name: 'email_search',
            caption: text,
            state: 'running',
            started_at_ms: T0,
            duration_ms: null,
            step_id: 'p1'
          }
        ],
        plan_steps: [{ step_id: 'p1', title: '查报价', status: 'running' }]
      })
    )
    const el = document.querySelector('[data-step-id="p1"] [data-work-text]')!
    expect(el.textContent).toBe(`${i18n.t('chat.toolTitle.email_search')}：${text}`)
    expect(document.querySelector('a, strong, b')).toBeNull()
  })
})
