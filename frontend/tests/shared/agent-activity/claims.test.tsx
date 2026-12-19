// @vitest-environment happy-dom
//
// 流光和循环标记的认领：全页最多一处，最晚认领的赢，释放后回到前一处。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'

import { useMarkLoopClaim, useShimmerClaim } from '@shared/agent-activity/claims'
import type { UseShimmerClaim } from '@shared/agent-activity/types'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function makeProbe(useClaim: UseShimmerClaim) {
  return function Probe({
    id,
    claimKey,
    wanted = true
  }: {
    id: string
    claimKey?: string
    wanted?: boolean
  }): React.JSX.Element {
    const won = useClaim(claimKey ?? id, wanted)
    return <span data-testid={id}>{won ? 'win' : 'lose'}</span>
  }
}

function text(id: string): string | null {
  return screen.getByTestId(id).textContent
}

/** 让后挂载的探针拿到更晚的认领时刻 */
function tick(): void {
  let now = 1000
  vi.spyOn(performance, 'now').mockImplementation(() => (now += 10))
}

describe.each([
  ['流光 useShimmerClaim', useShimmerClaim],
  ['循环标记 useMarkLoopClaim', useMarkLoopClaim]
] as const)('%s', (_name, useClaim) => {
  const Probe = makeProbe(useClaim)

  test('单独一处想要时拿到', () => {
    render(<Probe id="a" />)
    expect(text('a')).toBe('win')
  })

  test('不想要的不会拿到', () => {
    render(<Probe id="a" wanted={false} />)
    expect(text('a')).toBe('lose')
  })

  test('两处同时想要，只有最晚认领的拿到', () => {
    tick()
    render(
      <>
        <Probe id="a" />
        <Probe id="b" />
      </>
    )
    expect(text('a')).toBe('lose')
    expect(text('b')).toBe('win')
  })

  test('赢家释放（卸载或不再想要）后回到前一处', () => {
    tick()
    const { rerender } = render(
      <>
        <Probe id="a" />
        <Probe id="b" />
      </>
    )
    expect(text('b')).toBe('win')

    rerender(
      <>
        <Probe id="a" />
        <Probe id="b" wanted={false} />
      </>
    )
    expect(text('a')).toBe('win')
    expect(text('b')).toBe('lose')

    rerender(
      <>
        <Probe id="a" />
        <Probe id="b" />
      </>
    )
    expect(text('b')).toBe('win')

    rerender(<Probe id="a" />)
    expect(text('a')).toBe('win')
  })

  test('key 变了视为新的认领：认领时刻刷新，抢回流光', () => {
    tick()
    const { rerender } = render(
      <>
        <Probe id="a" claimKey="a1" />
        <Probe id="b" claimKey="b1" />
      </>
    )
    expect(text('b')).toBe('win')

    act(() => {
      rerender(
        <>
          <Probe id="a" claimKey="a2" />
          <Probe id="b" claimKey="b1" />
        </>
      )
    })
    expect(text('a')).toBe('win')
    expect(text('b')).toBe('lose')
  })
})

describe('两个注册表互相独立', () => {
  test('流光的赢家不影响循环的赢家', () => {
    tick()
    const ShimmerProbe = makeProbe(useShimmerClaim)
    const LoopProbe = makeProbe(useMarkLoopClaim)
    render(
      <>
        <ShimmerProbe id="s" />
        <LoopProbe id="l" />
      </>
    )
    expect(text('s')).toBe('win')
    expect(text('l')).toBe('win')
  })
})
