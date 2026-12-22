// @vitest-environment happy-dom
//
// 只画指示层的标记（MarkIndicator）、换句的壳（MarkLabelSwap）、几何、回合阶段到助手状态的对应。
// 这几样是给聊天的回合头像行用的：那里的头像由聊天侧自己画，共享层只叠指示、只管换句。

import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'
import { useIsPresent } from 'motion/react'

import i18n from '@shared/i18n'
import { MarkIndicator, MarkLabel, MarkLabelSwap } from '@shared/agent-activity/AssistantMark'
import { markGeometry } from '@shared/agent-activity/mark-geometry'
import { turnStageToAssistantState } from '@shared/agent-activity/mark-states'
import { SharedMotionContext, defaultMotionEnv } from '@shared/agent-activity/motion-env'
import type { AssistantState, SharedMotionEnv } from '@shared/agent-activity/types'
import type { TurnStage } from '@shared/assistant/runtime/useTurnStage'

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
  test('20 及以下不画计数，再大才画', () => {
    for (const size of [16, 20]) {
      expect(markGeometry(size)).toMatchObject({ capH: 0, capFont: 0 })
    }
    for (const size of [22, 28, 32, 56]) {
      expect(markGeometry(size).capFont).toBeGreaterThanOrEqual(9)
    }
  })

  test('尺寸变大时每个数都不变小', () => {
    const sizes = [22, 28, 32, 48, 56].map(markGeometry)
    for (let i = 1; i < sizes.length; i++) {
      for (const key of ['capH', 'capFont'] as const) {
        expect(sizes[i][key], key).toBeGreaterThanOrEqual(sizes[i - 1][key])
      }
      expect(sizes[i].bang.size).toBeGreaterThanOrEqual(sizes[i - 1].bang.size)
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
    expect(container.querySelector('[data-bot-avatar]')).toBeNull()
    expect(screen.queryByRole('img')).toBeNull()
    expect(indicator().getAttribute('aria-hidden')).toBe('true')
    expect(indicator().dataset.visual).toBe('waiting')
    // 挖空色靠 aa-root 给
    expect(indicator().classList.contains('aa-root')).toBe(true)
    expect(container.querySelector('[data-aa-bang]')).toBeNull()
    expect(container.querySelector('[data-aa-dot]')).toBeTruthy()
  })

  test.each([
    ['resting', false, false],
    ['checking', false, false],
    ['running', false, false],
    ['drafting', false, false],
    ['waiting', true, false],
    ['done', false, false],
    ['stuck', false, false],
    ['error', false, true]
  ] as [AssistantState, boolean, boolean][])(
    '%s：圆点 %s，感叹号 %s，16 和 28 一样',
    (state, dot, bang) => {
      for (const size of [16, 28]) {
        const { unmount } = render(withEnv(live, <MarkIndicator state={state} size={size} />))
        expect(indicator().querySelector('[data-aa-dot]') !== null).toBe(dot)
        expect(indicator().querySelector('[data-aa-bang]') !== null).toBe(bang)
        unmount()
      }
    }
  )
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
