// @vitest-environment happy-dom
//
// 只画指示层的标记（MarkIndicator）、换句的壳（MarkLabelSwap）、几何表的 28 一档、回合阶段到助手状态的对应。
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

describe('几何表', () => {
  test('原有四档的数值不变', () => {
    const pick = (size: 16 | 22 | 32 | 48): number[] => {
      const g = markGeometry(size)
      return [g.stroke, g.gap, g.dotD, g.checkD, g.warnW, g.halo, g.capH, g.capFont]
    }
    expect(pick(16)).toEqual([1.5, 1.25, 6, 8, 9.5, 1.25, 0, 0])
    expect(pick(22)).toEqual([1.6, 1.5, 7, 9, 10.5, 1.5, 12, 9])
    expect(pick(32)).toEqual([1.9, 2, 10, 13, 15, 1.75, 15, 10])
    expect(pick(48)).toEqual([2.4, 2.75, 14, 19, 22, 2.25, 20, 13])
  })

  test('28 一档的每个数都落在 22 和 32 之间', () => {
    const lo = markGeometry(22)
    const mid = markGeometry(28)
    const hi = markGeometry(32)
    for (const key of [
      'stroke',
      'gap',
      'dotD',
      'checkD',
      'warnW',
      'halo',
      'capH',
      'ringR'
    ] as const) {
      expect(mid[key], key).toBeGreaterThan(lo[key])
      expect(mid[key], key).toBeLessThan(hi[key])
    }
    expect(mid.size).toBe(28)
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
    expect(container.querySelectorAll('svg')).toHaveLength(1)
    expect(container.querySelector('[data-aa-dot]')).toBeTruthy()
  })

  test('28：覆盖层比标记框四周各多出一圈，画在框外', () => {
    render(
      withEnv(
        live,
        <Frame>
          <MarkIndicator state="running" size={28} />
        </Frame>
      )
    )
    const g = markGeometry(28)
    const svg = indicator().querySelector('svg')!
    expect(svg.getAttribute('width')).toBe(String(28 + g.pad * 2))
    expect(svg.style.left).toBe(`${-g.pad}px`)
    expect(svg.style.top).toBe(`${-g.pad}px`)
    expect(g.pad).toBeGreaterThan(0)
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
