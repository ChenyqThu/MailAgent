// @vitest-environment happy-dom
//
// 步骤流组件：状态图标、焦点和流光（全页一处）、减少动效、回调、完成后的收起、纯文本。

import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'

import i18n from '@shared/i18n'
import { ActivityStepList } from '@shared/agent-activity/ActivityStepList'
import { SharedMotionContext, defaultMotionEnv } from '@shared/agent-activity/motion-env'
import type {
  ActivityRun,
  ActivityStep,
  ActivityStepListProps,
  SharedMotionEnv
} from '@shared/agent-activity/types'
import { MOTION_TOKENS } from '@shared/lib/motion-tokens'

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN')
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

/** tests/setup.ts 让系统上报「减少动效」；流光走 ShimmerText，自己读系统设置，所以要放开 */
function allowSystemMotion(): void {
  vi.stubGlobal(
    'matchMedia',
    (query: string) =>
      ({
        matches: false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
        addListener: () => {},
        removeListener: () => {},
        dispatchEvent: () => false,
        onchange: null
      }) as unknown as MediaQueryList
  )
}

const live = defaultMotionEnv(false)
const reducedEnv = defaultMotionEnv(true)

function step(id: string, patch: Partial<ActivityStep> = {}): ActivityStep {
  return {
    id,
    title: `步骤 ${id}`,
    status: 'pending',
    calls: [],
    outputIds: [],
    lastActivityAt: 0,
    ...patch
  }
}

function run(patch: Partial<ActivityRun> = {}): ActivityRun {
  return {
    id: 'r1',
    phase: 'running',
    activity: 'running',
    steps: [step('a')],
    outputs: [],
    seq: 1,
    ...patch
  }
}

function list(
  env: SharedMotionEnv,
  r: ActivityRun,
  props: Partial<ActivityStepListProps> = {}
): React.JSX.Element {
  return (
    <SharedMotionContext.Provider value={env}>
      <ActivityStepList run={r} claimKey="k1" {...props} />
    </SharedMotionContext.Provider>
  )
}

const rowOf = (id: string): HTMLElement =>
  document.querySelector<HTMLElement>(`[data-step-id="${id}"]`)!

describe('步骤行', () => {
  test('每步一个图标，状态和步骤状态对应', () => {
    const statuses: [ActivityStep['status'], string][] = [
      ['pending', 'todo'],
      ['running', 'running'],
      ['needs-me', 'waiting'],
      ['stalled', 'stuck'],
      ['stopped', 'stopped'],
      ['failed', 'failed'],
      ['done', 'done']
    ]
    const steps = statuses.map(([status], i) =>
      step(`s${i}`, { status, work: '在做事', note: '说明' })
    )
    render(list(reducedEnv, run({ steps, phase: 'running' }), { collapseWhenDone: false }))
    statuses.forEach(([status, icon], i) => {
      const row = rowOf(`s${i}`)
      expect(row.dataset.stepStatus).toBe(status)
      expect(row.querySelector('svg')!.getAttribute('data-state')).toBe(icon)
    })
  })

  test('停下的步骤显示说明；进行中的显示工作说明', () => {
    render(
      list(
        reducedEnv,
        run({
          steps: [
            step('a', { status: 'stalled', note: '这一步比预期久', work: '被说明盖过' }),
            step('b', { status: 'running', work: '正在读上周的数据' })
          ]
        })
      )
    )
    expect(within(rowOf('a')).getByText('这一步比预期久')).toBeTruthy()
    expect(within(rowOf('b')).getByText('正在读上周的数据')).toBeTruthy()
  })

  test('完成的步骤带出第一份产出的标题', () => {
    render(
      list(
        reducedEnv,
        run({
          steps: [step('a', { status: 'done', outputIds: ['o1'] })],
          outputs: [{ id: 'o1', kind: 'doc', title: '周报' }]
        })
      )
    )
    expect(within(rowOf('a')).getByText('产出 · 周报')).toBeTruthy()
  })

  test('步骤标题、工作说明、说明、工具结果都按纯文本显示', () => {
    const hostile = '<b>粗体</b><img src=x onerror=alert(1)>'
    const { container } = render(
      list(
        reducedEnv,
        run({
          steps: [
            step('a', {
              title: hostile,
              status: 'running',
              work: hostile,
              calls: [
                {
                  id: 'c1',
                  name: 'email_search',
                  label: hostile,
                  detail: hostile,
                  status: 'done',
                  result: hostile
                }
              ]
            }),
            step('b', { status: 'stalled', note: hostile })
          ]
        })
      )
    )
    fireEvent.click(screen.getAllByRole('button', { name: /次工具调用/ })[0]!)
    expect(screen.getAllByText(hostile, { exact: false }).length).toBeGreaterThan(0)
    expect(container.querySelector('b')).toBeNull()
    expect(container.querySelector('img')).toBeNull()
  })
})

describe('流光和焦点', () => {
  test('进行中的步骤里最近有动静的那一步拿到流光，用 ShimmerText 并带令牌周期', () => {
    allowSystemMotion()
    render(
      list(
        live,
        run({
          steps: [
            step('a', { status: 'running', work: '旧的一步', lastActivityAt: 100 }),
            step('b', { status: 'running', work: '最新的一步', lastActivityAt: 200 })
          ]
        })
      )
    )
    expect(rowOf('b').dataset.focus).toBe('true')
    expect(rowOf('a').dataset.focus).toBe('false')
    const on = document.querySelectorAll('[data-shimmer="on"]')
    expect(on).toHaveLength(1)
    expect(rowOf('b').contains(on[0]!)).toBe(true)
    const win = on[0]!.querySelector<HTMLElement>('.shimmer-text-win')!
    expect(win.style.animationDuration).toBe(`${MOTION_TOKENS.shimmer.period}ms`)
    expect(on[0]!.querySelector<HTMLElement>('.shimmer-text-hi')!.style.animationDuration).toBe(
      `${MOTION_TOKENS.shimmer.period}ms`
    )
  })

  test('慢放时流光周期变长', () => {
    allowSystemMotion()
    render(
      list(
        { ...live, speed: 0.5 },
        run({ steps: [step('a', { status: 'running', work: '在做', lastActivityAt: 1 })] })
      )
    )
    expect(
      document.querySelector<HTMLElement>('[data-shimmer="on"] .shimmer-text-win')!.style
        .animationDuration
    ).toBe(`${MOTION_TOKENS.shimmer.period * 2}ms`)
  })

  test('两个清单同屏：全页只有一处流光，落在最晚认领的那个', () => {
    allowSystemMotion()
    let now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 10))
    const mk = (id: string): ActivityRun =>
      run({
        id,
        steps: [step(`${id}-s`, { status: 'running', work: `${id} 在做`, lastActivityAt: 1 })]
      })
    render(
      <SharedMotionContext.Provider value={live}>
        <ActivityStepList run={mk('x')} claimKey="x" />
        <ActivityStepList run={mk('y')} claimKey="y" />
      </SharedMotionContext.Provider>
    )
    const on = document.querySelectorAll('[data-shimmer="on"]')
    expect(on).toHaveLength(1)
    expect(rowOf('y-s').contains(on[0]!)).toBe(true)
  })

  test('减少动效：不流光，说明静态加粗，写明「第 n / N 步」', () => {
    render(
      list(
        reducedEnv,
        run({
          steps: [
            step('a', { status: 'done' }),
            step('b', { status: 'running', work: '正在写草稿', lastActivityAt: 5 })
          ]
        })
      )
    )
    expect(document.querySelectorAll('[data-shimmer="on"]')).toHaveLength(0)
    expect(document.querySelector('.shimmer-text')).toBeNull()
    expect(within(rowOf('b')).getByText('第 2 / 2 步')).toBeTruthy()
    expect(within(rowOf('b')).getByText('正在写草稿').className).toContain('font-semibold')
    expect(within(rowOf('a')).queryByText(/第 \d \/ \d 步/)).toBeNull()
  })

  test('焦点最短停留：另一步有了更新的动静，停留够了才跟过去', () => {
    allowSystemMotion()
    vi.useFakeTimers()
    const steps = (aAt: number, bAt: number): ActivityStep[] => [
      step('a', { status: 'running', work: 'A', lastActivityAt: aAt }),
      step('b', { status: 'running', work: 'B', lastActivityAt: bAt })
    ]
    const { rerender } = render(list(live, run({ steps: steps(1, 2) })))
    expect(rowOf('b').dataset.focus).toBe('true')

    act(() => {
      vi.advanceTimersByTime(300)
    })
    rerender(list(live, run({ steps: steps(3, 2) })))
    expect(rowOf('b').dataset.focus).toBe('true')

    act(() => {
      vi.advanceTimersByTime(live.run.focusDwell - 300 - 1)
    })
    expect(rowOf('b').dataset.focus).toBe('true')
    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(rowOf('a').dataset.focus).toBe('true')
  })

  test('焦点步骤结束时立即换，不等停留', () => {
    allowSystemMotion()
    const { rerender } = render(
      list(
        live,
        run({
          steps: [
            step('a', { status: 'running', lastActivityAt: 1 }),
            step('b', { status: 'running', lastActivityAt: 2 })
          ]
        })
      )
    )
    expect(rowOf('b').dataset.focus).toBe('true')
    rerender(
      list(
        live,
        run({
          steps: [
            step('a', { status: 'running', lastActivityAt: 1 }),
            step('b', { status: 'done', lastActivityAt: 2 })
          ]
        })
      )
    )
    expect(rowOf('a').dataset.focus).toBe('true')
  })
})

describe('外面给的焦点（focusStepId）', () => {
  const twoRunning = (aAt: number, bAt: number): ActivityRun =>
    run({
      steps: [
        step('a', { status: 'running', work: 'A', lastActivityAt: aAt }),
        step('b', { status: 'running', work: 'B', lastActivityAt: bAt })
      ]
    })

  test('传了就用它：即使另一步的动静更新，焦点和流光都在它指的那一步', () => {
    allowSystemMotion()
    const { rerender } = render(list(live, twoRunning(1, 2), { focusStepId: 'a' }))
    expect(rowOf('a').dataset.focus).toBe('true')
    expect(rowOf('b').dataset.focus).toBe('false')
    rerender(list(live, twoRunning(1, 9), { focusStepId: 'a' }))
    expect(rowOf('a').dataset.focus).toBe('true')
    const on = document.querySelectorAll('[data-shimmer="on"]')
    expect(on).toHaveLength(1)
    expect(rowOf('a').contains(on[0]!)).toBe(true)
  })

  test('传 null：没有焦点行，也没有流光', () => {
    allowSystemMotion()
    render(list(live, twoRunning(1, 2), { focusStepId: null }))
    expect(document.querySelectorAll('[data-focus="true"]')).toHaveLength(0)
    expect(document.querySelectorAll('[data-shimmer="on"]')).toHaveLength(0)
  })

  test('不传：照旧由组件自己派生（最近有动静的那一步）', () => {
    allowSystemMotion()
    render(list(live, twoRunning(1, 2)))
    expect(rowOf('b').dataset.focus).toBe('true')
  })
})

describe('回调', () => {
  const waiting = run({
    phase: 'needs-me',
    steps: [step('a', { status: 'needs-me', decisionId: 'd1' })]
  })

  test('needs-me 的步骤：点「去回答」交出决策卡 id 和步骤 id', () => {
    const onGoAnswer = vi.fn()
    render(list(reducedEnv, waiting, { onGoAnswer }))
    fireEvent.click(screen.getByRole('button', { name: '去回答' }))
    expect(onGoAnswer).toHaveBeenCalledWith('d1', 'a')
  })

  test('没有 onGoAnswer 时不显示入口，只有「停在这里」的一句', () => {
    render(list(reducedEnv, waiting))
    expect(screen.queryByRole('button', { name: '去回答' })).toBeNull()
    expect(screen.getByText('停在这里，等我回答')).toBeTruthy()
  })

  test('带 live 的工具调用：运行中提供「看它在做什么」，点击交出步骤、调用和类别', () => {
    const onWatchLive = vi.fn()
    const r = run({
      steps: [
        step('a', {
          status: 'running',
          work: '在看看板',
          calls: [
            { id: 'c0', name: 'email_search', label: '邮件', status: 'done' },
            {
              id: 'c1',
              name: 'browser_use',
              label: 'Browser Use',
              status: 'running',
              live: 'browser'
            }
          ]
        })
      ]
    })
    render(list(reducedEnv, r, { onWatchLive }))
    fireEvent.click(screen.getByRole('button', { name: '看它在做什么' }))
    expect(onWatchLive).toHaveBeenCalledWith('a', 'c1', 'browser')
  })

  test('没有 live 的调用、或步骤已停下时没有「看它在做什么」', () => {
    const onWatchLive = vi.fn()
    const plain = run({
      steps: [
        step('a', {
          status: 'running',
          calls: [{ id: 'c0', name: 'email_search', label: '邮件', status: 'running' }]
        })
      ]
    })
    const { rerender } = render(list(reducedEnv, plain, { onWatchLive }))
    expect(screen.queryByRole('button', { name: '看它在做什么' })).toBeNull()

    const stopped = run({
      steps: [
        step('a', {
          status: 'stopped',
          note: '登录过期',
          calls: [{ id: 'c1', name: 'b', label: 'B', status: 'failed', live: 'computer' }]
        })
      ]
    })
    rerender(list(reducedEnv, stopped, { onWatchLive }))
    expect(screen.queryByRole('button', { name: '看它在做什么' })).toBeNull()
  })

  test('renderStepExtra 的内容出现在对应步骤下面', () => {
    render(
      list(reducedEnv, waiting, {
        renderStepExtra: (s) => <p key="x">额外内容 {s.id}</p>
      })
    )
    expect(within(rowOf('a')).getByText('额外内容 a')).toBeTruthy()
  })
})

describe('工具调用', () => {
  const withCalls = run({
    steps: [
      step('a', {
        status: 'running',
        work: '在查',
        calls: [
          {
            id: 'c1',
            name: 'email_search',
            label: '邮件',
            detail: '搜索「评审」',
            status: 'done',
            durationMs: 420,
            result: '找到 3 封'
          },
          {
            id: 'c2',
            name: 'library_read',
            label: '资料库',
            status: 'done',
            durationMs: 1250,
            result: '读了 2 份'
          },
          { id: 'c3', name: 'teams_send', label: 'Teams', status: 'failed', result: '发送失败' },
          { id: 'c4', name: 'notion_sync', label: 'Notion', status: 'running' }
        ]
      })
    ]
  })

  test('折叠条显示调用数和进行中的数；点开逐行显示名称、耗时和结果', () => {
    render(list(reducedEnv, withCalls))
    const toggle = screen.getByRole('button', { name: /4 次工具调用/ })
    expect(toggle.textContent).toContain('1 个进行中')
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(screen.queryByText('找到 3 封')).toBeNull()

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(screen.getByText('找到 3 封')).toBeTruthy()
    expect(screen.getByText('420 ms')).toBeTruthy()
    expect(screen.getByText('1.3 s')).toBeTruthy()
    expect(screen.getByText('发送失败').className).toContain('text-fail')
    expect(screen.getByText('进行中', { selector: 'p' })).toBeTruthy()
  })
})

describe('完成后', () => {
  const done = run({
    phase: 'done',
    summary: '2 步 · 3 分钟 · 1 份产出',
    steps: [
      step('a', { status: 'done', title: '查邮件', outputIds: ['o1'] }),
      step('b', { status: 'done', title: '写草稿' })
    ],
    outputs: [{ id: 'o1', kind: 'doc', title: '评审材料', meta: '3 页' }]
  })

  test('挂载时已是完成态：直接是一行摘要加产出卡片，步骤收起', () => {
    render(list(reducedEnv, done))
    expect(screen.getByText('2 步 · 3 分钟 · 1 份产出')).toBeTruthy()
    expect(screen.getByText('评审材料')).toBeTruthy()
    expect(screen.queryByText('查邮件')).toBeNull()
    expect(document.querySelector('[data-step-list]')).toBeNull()
  })

  test('摘要可以点开再看一遍步骤，再点收起', async () => {
    render(list(reducedEnv, done))
    const summary = screen.getByRole('button', { name: /展开步骤/ })
    fireEvent.click(summary)
    expect(screen.getByText('查邮件')).toBeTruthy()
    expect(screen.getByRole('button', { name: /收起步骤/ })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: /收起步骤/ }))
    await waitFor(() => expect(screen.queryByText('查邮件')).toBeNull())
  })

  test('运行中变为完成：清单离场之后摘要和产出卡片出现', async () => {
    const { rerender } = render(list(reducedEnv, { ...done, phase: 'running', summary: undefined }))
    expect(screen.getByText('查邮件')).toBeTruthy()
    rerender(list(reducedEnv, done))
    await waitFor(() => expect(screen.getByText('2 步 · 3 分钟 · 1 份产出')).toBeTruthy())
    expect(screen.getByText('评审材料')).toBeTruthy()
    expect(screen.queryByText('查邮件')).toBeNull()
  })

  test('collapseWhenDone 为假：清单保持展开，产出卡片直接出现', () => {
    render(list(reducedEnv, done, { collapseWhenDone: false }))
    expect(screen.getByText('查邮件')).toBeTruthy()
    expect(screen.getByText('评审材料')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /展开步骤/ })).toBeNull()
  })

  test('收成一行的图标缺省是完成勾，运行可以另指定', () => {
    const icon = (): string | null | undefined =>
      document.querySelector('[data-run-summary] svg')?.getAttribute('data-state')
    const { rerender } = render(list(reducedEnv, done))
    expect(icon()).toBe('done')
    rerender(list(reducedEnv, { ...done, summaryIcon: 'waiting' }))
    expect(icon()).toBe('waiting')
  })

  test('没有总结就没有可收成的一行：清单保持展开', () => {
    render(list(reducedEnv, { ...done, summary: undefined }))
    expect(screen.getByText('查邮件')).toBeTruthy()
  })

  test('点产出卡片交出产出', () => {
    const onOpenOutput = vi.fn()
    render(list(reducedEnv, done, { onOpenOutput }))
    fireEvent.click(screen.getByRole('button', { name: /评审材料/ }))
    expect(onOpenOutput).toHaveBeenCalledWith(done.outputs[0])
  })
})
