// @vitest-environment happy-dom
//
// 只画指示层的标记（MarkIndicator）、换句的壳（MarkLabelSwap）、几何、回合阶段到助手状态的对应。
// 这几样是给聊天的回合头像行用的：那里的头像由聊天侧自己画，共享层只叠指示、只管换句。

import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { useIsPresent } from 'motion/react'

import i18n from '@shared/i18n'
import {
  AssistantMark,
  MarkIndicator,
  MarkLabel,
  MarkLabelSwap
} from '@shared/agent-activity/AssistantMark'
import { markGeometry } from '@shared/agent-activity/mark-geometry'
import { turnStageToAssistantState } from '@shared/agent-activity/mark-states'
import { SharedMotionContext, defaultMotionEnv } from '@shared/agent-activity/motion-env'
import type { AssistantState, SharedMotionEnv } from '@shared/agent-activity/types'
import type { TurnStage } from '@shared/assistant/runtime/useTurnStage'

vi.mock('@shared/bot-avatar/BotAvatar', () => ({
  BotAvatar: () => <span data-testid="bot" />
}))

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN')
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function withEnv(env: SharedMotionEnv, ui: React.ReactNode): React.JSX.Element {
  return <SharedMotionContext.Provider value={env}>{ui}</SharedMotionContext.Provider>
}

const live = defaultMotionEnv(false)
const reducedEnv = defaultMotionEnv(true)

function Frame({ children }: { children: React.ReactNode }): React.JSX.Element {
  return (
    <span data-testid="frame" style={{ position: 'relative', width: 28, height: 28 }}>
      {children}
    </span>
  )
}

function indicator(): HTMLElement {
  return document.querySelector<HTMLElement>('[data-aa-indicator]')!
}

describe('几何', () => {
  test('20 及以下不画环也不画计数，再大才画', () => {
    for (const size of [16, 20]) {
      expect(markGeometry(size)).toMatchObject({ hasRing: false, capH: 0, capFont: 0 })
    }
    for (const size of [22, 28, 32, 56]) {
      const g = markGeometry(size)
      expect(g.hasRing).toBe(true)
      expect(g.capFont).toBeGreaterThanOrEqual(9)
      // 环整个在标记框外沿和 pad 之间
      expect(g.ringR + g.ringWidth / 2).toBeCloseTo(size / 2 + g.pad)
    }
  })

  test('尺寸变大时每个数都不变小', () => {
    const sizes = [22, 28, 32, 48, 56].map(markGeometry)
    for (let i = 1; i < sizes.length; i++) {
      for (const key of ['ringR', 'ringWidth', 'pad', 'capH', 'capFont'] as const) {
        expect(sizes[i][key], key).toBeGreaterThanOrEqual(sizes[i - 1][key])
      }
      expect(sizes[i].badge.size).toBeGreaterThanOrEqual(sizes[i - 1].badge.size)
    }
  })
})

describe('回合阶段到助手状态', () => {
  test.each([
    ['idle', 'resting'],
    ['connecting', 'checking'],
    ['thinking', 'checking'],
    ['calling-tool', 'running'],
    ['writing', 'drafting'],
    ['awaiting-approval', 'waiting'],
    ['stalled', 'stuck'],
    ['error', 'error']
  ] as [TurnStage, AssistantState][])('%s → %s', (stage, state) => {
    expect(turnStageToAssistantState(stage)).toBe(state)
  })
})

describe('MarkIndicator', () => {
  test('只有指示层：不画头像，不进无障碍树，状态落在 data-visual', () => {
    const { container } = render(
      withEnv(
        live,
        <Frame>
          <MarkIndicator state="waiting" size={28} />
        </Frame>
      )
    )
    expect(screen.queryByTestId('bot')).toBeNull()
    expect(screen.queryByRole('img')).toBeNull()
    expect(indicator().getAttribute('aria-hidden')).toBe('true')
    expect(indicator().dataset.visual).toBe('waiting')
    // 样式靠 aa-root 给循环动画和挖空色
    expect(indicator().classList.contains('aa-root')).toBe(true)
    expect(container.querySelector('[data-aa-ring], [data-aa-badge]')).toBeNull()
    expect(container.querySelector('[data-aa-dot]')).toBeTruthy()
  })

  test('28：环画在标记框外，四周各多出 pad', () => {
    render(
      withEnv(
        live,
        <Frame>
          <MarkIndicator state="running" size={28} />
        </Frame>
      )
    )
    const g = markGeometry(28)
    const ring = indicator().querySelector<HTMLElement>('[data-aa-ring]')!
    expect(ring.style.inset).toBe(`${-g.pad}px`)
    expect(Number(ring.querySelector('svg')!.getAttribute('width'))).toBeCloseTo(28 + g.pad * 2)
  })

  test.each([
    ['checking', 28, null, 'dots'],
    ['running', 28, 'running', null],
    ['running', 20, null, 'spin'],
    ['drafting', 28, null, 'pen'],
    ['done', 28, null, 'check'],
    ['stuck', 28, 'stuck', null],
    ['stuck', 20, null, 'pause'],
    ['error', 28, null, 'bang'],
    ['resting', 28, null, null]
  ] as [AssistantState, number, string | null, string | null][])(
    '%s（%i px）：环 %s，角标 %s',
    (state, size, ring, badge) => {
      render(withEnv(live, <MarkIndicator state={state} size={size} />))
      expect(indicator().querySelector<HTMLElement>('[data-aa-ring]')?.dataset.aaRing ?? null).toBe(
        ring
      )
      expect(
        indicator().querySelector<HTMLElement>('[data-aa-badge]')?.dataset.aaBadge ?? null
      ).toBe(badge)
    }
  )

  test('ringless（头像是图片）：执行中和卡住用角标代替环', () => {
    const { rerender } = render(withEnv(live, <MarkIndicator state="running" size={28} ringless />))
    expect(indicator().querySelector('[data-aa-ring]')).toBeNull()
    expect(indicator().querySelector('[data-aa-badge="spin"]')).not.toBeNull()
    rerender(withEnv(live, <MarkIndicator state="stuck" size={28} ringless />))
    expect(indicator().querySelector('[data-aa-badge="pause"]')).not.toBeNull()
  })

  test.each([
    ['checking', 'true'],
    ['running', 'true'],
    ['drafting', 'true'],
    ['resting', 'false'],
    ['waiting', 'false'],
    ['done', 'false'],
    ['stuck', 'false'],
    ['error', 'false']
  ] as [AssistantState, string][])('%s 单独存在时 data-loop 为 %s', (state, loop) => {
    render(
      withEnv(
        live,
        <Frame>
          <MarkIndicator state={state} size={28} />
        </Frame>
      )
    )
    expect(indicator().dataset.loop).toBe(loop)
  })

  test('和 AssistantMark 用同一个循环认领：后变成活动状态的在循环，另一个是静帧；让出后循环回去', () => {
    let now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 10))
    const tree = (state: AssistantState): React.JSX.Element =>
      withEnv(
        live,
        <>
          <AssistantMark state="running" size={16} />
          <Frame>
            <MarkIndicator state={state} size={28} />
          </Frame>
        </>
      )
    const markLoop = (): string | undefined =>
      document.querySelector<HTMLElement>('.aa-root[data-state]')!.dataset.loop

    const { rerender } = render(tree('resting'))
    expect(markLoop()).toBe('true')
    expect(indicator().dataset.loop).toBe('false')

    rerender(tree('running'))
    expect(indicator().dataset.loop).toBe('true')
    expect(markLoop()).toBe('false')

    rerender(tree('waiting'))
    expect(indicator().dataset.loop).toBe('false')
    expect(markLoop()).toBe('true')
  })

  test('减少动效：不循环，也不去认领（先挂载的循环标记不被抢）', () => {
    let now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 10))
    render(
      <>
        {withEnv(live, <AssistantMark state="running" size={16} />)}
        {withEnv(
          reducedEnv,
          <Frame>
            <MarkIndicator state="running" size={28} />
          </Frame>
        )}
      </>
    )
    expect(indicator().dataset.loop).toBe('false')
    expect(indicator().dataset.reduced).toBe('true')
    expect(document.querySelector<HTMLElement>('.aa-root[data-state]')!.dataset.loop).toBe('true')
  })
})

describe('MarkLabelSwap', () => {
  function Sentence({ id }: { id: string }): React.JSX.Element {
    const present = useIsPresent()
    return <span data-testid={id}>{present ? 'present' : 'leaving'}</span>
  }

  test('MarkLabel 的结构和类名不变：外层是换句的壳，里面一句带截断和颜色', () => {
    const { container } = render(withEnv(live, <MarkLabel text="正在读邮件" size={32} />))
    const shell = container.firstElementChild as HTMLElement
    expect(shell.className).toBe('relative inline-grid min-w-0 overflow-hidden text-body')
    expect(shell.children).toHaveLength(1)
    expect(shell.firstElementChild!.className).toBe('truncate text-ink-fg-2')
    expect(shell.textContent).toBe('正在读邮件')
  })

  test('swapKey 为 null：壳还在，里面没有句子', () => {
    const { container } = render(
      withEnv(
        live,
        <MarkLabelSwap swapKey={null} itemClassName="truncate">
          不该出现
        </MarkLabelSwap>
      )
    )
    const shell = container.firstElementChild as HTMLElement
    expect(shell.children).toHaveLength(0)
    expect(shell.textContent).toBe('')
  })

  test('换句时旧句还留在壳里离场，句子里能知道自己正在离场', () => {
    const tree = (key: string): React.JSX.Element =>
      withEnv(
        live,
        <MarkLabelSwap swapKey={key} itemClassName="truncate">
          <Sentence id={key} />
        </MarkLabelSwap>
      )
    const { rerender } = render(tree('a'))
    expect(screen.getByTestId('a').textContent).toBe('present')

    rerender(tree('b'))
    expect(screen.getByTestId('a').textContent).toBe('leaving')
    expect(screen.getByTestId('b').textContent).toBe('present')
  })

  test('swapKey 不变、内容变：原地更新，不多出一句', () => {
    const tree = (text: string): React.JSX.Element =>
      withEnv(
        live,
        <MarkLabelSwap swapKey="same" itemClassName="truncate">
          {text}
        </MarkLabelSwap>
      )
    const { container, rerender } = render(tree('正在搜索「a」…'))
    rerender(tree('正在搜索「ab」…'))
    const shell = container.firstElementChild as HTMLElement
    expect(shell.children).toHaveLength(1)
    expect(shell.textContent).toBe('正在搜索「ab」…')
  })
})
