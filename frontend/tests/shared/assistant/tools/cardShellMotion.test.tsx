// @vitest-environment happy-dom
//
// 审批操作条和详情箭头的动效参数，从第一次渲染起就按系统的减少动效设置取：开着减少动效时，
// 没有任何一次渲染带着按压缩放，退场和箭头转动的时长都是 0。
// motion 的属性不落到 DOM 上，这里把 motion 换成只记录属性的桩。
//
// tests/setup.ts 让用例缺省处在减少动效下，要看正常动效的用例自己改写 matchMedia。

import { createElement } from 'react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

import i18n from '@shared/i18n'
import { ApprovalActions, CardDetails, CardFrame } from '@shared/assistant/tools/_cardShell'
import { DUR, MOTION_TOKENS, SPRING_SWAP } from '@shared/lib/motion-tokens'

await i18n.changeLanguage('zh-CN')

interface Recorded {
  tag: string
  whileTap: unknown
  transition: unknown
}

const seen = vi.hoisted(() => ({ renders: [] as Recorded[] }))

vi.mock('motion/react', () => {
  const MOTION_ONLY = new Set(['whileTap', 'transition', 'initial', 'animate', 'exit'])
  const stub =
    (tag: string) =>
    (props: Record<string, unknown>): React.JSX.Element => {
      seen.renders.push({ tag, whileTap: props.whileTap, transition: props.transition })
      return createElement(
        tag,
        Object.fromEntries(Object.entries(props).filter(([name]) => !MOTION_ONLY.has(name)))
      )
    }
  return {
    AnimatePresence: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    motion: { div: stub('div'), button: stub('button'), span: stub('span') }
  }
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  seen.renders.length = 0
})

function renderCard(): void {
  render(
    <CardFrame icon={null} title="归档" phase="pending">
      <CardDetails>
        <div>payload</div>
      </CardDetails>
      <ApprovalActions onApprove={vi.fn()} onReject={vi.fn()} />
    </CardFrame>
  )
}

const of = (tag: string): Recorded[] => seen.renders.filter((r) => r.tag === tag)

describe('审批操作条的动效参数跟着系统的减少动效设置', () => {
  test('减少动效：第一次渲染起就没有按压缩放，退场和箭头转动不带时长', () => {
    renderCard()
    expect(screen.getByRole('button', { name: '批准' })).toBeTruthy()

    expect(of('button').length).toBeGreaterThanOrEqual(2)
    for (const button of of('button')) expect(button.whileTap).toBeUndefined()
    expect(of('div').length).toBeGreaterThanOrEqual(1)
    for (const row of of('div')) expect(row.transition).toMatchObject({ duration: 0 })
    expect(of('span').length).toBeGreaterThanOrEqual(1)
    for (const chevron of of('span')) expect(chevron.transition).toEqual({ duration: 0 })
  })

  test('正常动效：按压缩放和退场时长取令牌，箭头用 swap 弹簧', () => {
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
    renderCard()

    expect(of('button').length).toBeGreaterThanOrEqual(2)
    for (const button of of('button')) {
      expect(button.whileTap).toEqual({ scale: MOTION_TOKENS.press.scale })
    }
    for (const row of of('div')) expect(row.transition).toMatchObject({ duration: DUR.base })
    for (const chevron of of('span')) expect(chevron.transition).toEqual(SPRING_SWAP)
  })
})
