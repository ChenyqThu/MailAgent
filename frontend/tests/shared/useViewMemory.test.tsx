// @vitest-environment happy-dom

import { act, cleanup, render } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const tabScroll = new Map<string, number>()
vi.mock('@shared/state/tab-workspace-bridge', () => ({
  getObjectTabScroll: vi.fn((kind: string, id: number) => tabScroll.get(`${kind}:${id}`) ?? 0),
  saveObjectTabScroll: vi.fn((kind: string, id: number, top: number) => {
    tabScroll.set(`${kind}:${id}`, top)
  })
}))

const { useViewMemory } = await import('@shared/hooks/useViewMemory')

interface Props {
  routeKey?: string
  objectKey: string | number | null
  ready?: boolean
  rows?: string[]
}

let onScroll: (top: number) => void = () => {}

function View({
  routeKey = 'test:view',
  objectKey,
  ready = true,
  rows = []
}: Props): React.ReactElement {
  const ref = useRef<HTMLDivElement | null>(null)
  onScroll = useViewMemory(routeKey, objectKey, {
    scrollRef: ref,
    ready,
    focusAttr: 'data-row'
  }).onScroll
  return (
    <div ref={ref} data-testid="scroller">
      {rows.map((row) => (
        <button key={row} type="button" data-row={row}>
          {row}
        </button>
      ))}
    </div>
  )
}

function scroller(): HTMLElement {
  return document.querySelector('[data-testid="scroller"]')!
}

function scrollTo(top: number): void {
  scroller().scrollTop = top
  act(() => onScroll(top))
}

let route = 0
function freshRoute(): string {
  route += 1
  return `test:view${route}`
}

beforeEach(() => {
  tabScroll.clear()
})

afterEach(() => {
  cleanup()
})

describe('useViewMemory', () => {
  test('同一个容器换到第一次打开的对象时滚动归零，回到看过的对象恢复原位置', () => {
    const routeKey = freshRoute()
    const { rerender } = render(<View routeKey={routeKey} objectKey="a" />)
    scrollTo(300)
    rerender(<View routeKey={routeKey} objectKey="b" />)
    expect(scroller().scrollTop).toBe(0)
    scrollTo(120)
    rerender(<View routeKey={routeKey} objectKey="a" />)
    expect(scroller().scrollTop).toBe(300)
    rerender(<View routeKey={routeKey} objectKey="b" />)
    expect(scroller().scrollTop).toBe(120)
  })

  test('数据没就绪时不恢复，也不把残留的滚动记到新对象上', () => {
    const routeKey = freshRoute()
    const { rerender } = render(<View routeKey={routeKey} objectKey="a" />)
    scrollTo(300)
    rerender(<View routeKey={routeKey} objectKey="b" ready={false} />)
    expect(scroller().scrollTop).toBe(300)
    // 还在显示上一个对象时的滚动不属于 b
    scrollTo(280)
    rerender(<View routeKey={routeKey} objectKey="c" ready={false} />)
    rerender(<View routeKey={routeKey} objectKey="b" ready />)
    expect(scroller().scrollTop).toBe(0)
  })

  test('卸载后再挂载回同一个对象，位置还在', () => {
    const routeKey = freshRoute()
    const first = render(<View routeKey={routeKey} objectKey="a" />)
    scrollTo(240)
    first.unmount()
    render(<View routeKey={routeKey} objectKey="a" />)
    expect(scroller().scrollTop).toBe(240)
  })

  test('邮件和事项的位置存进标签', async () => {
    const bridge = await import('@shared/state/tab-workspace-bridge')
    tabScroll.set('email:7', 500)
    const { rerender } = render(<View routeKey="email" objectKey={7} />)
    expect(bridge.getObjectTabScroll).toHaveBeenCalledWith('email', 7)
    expect(scroller().scrollTop).toBe(500)
    scrollTo(640)
    rerender(<View routeKey="email" objectKey={8} />)
    expect(bridge.saveObjectTabScroll).toHaveBeenCalledWith('email', 7, 640)
    expect(scroller().scrollTop).toBe(0)
  })

  test('回到对象时聚焦离开前的那一行；那一行不在了就聚焦相邻的一行', () => {
    const routeKey = freshRoute()
    const rows = ['r1', 'r2', 'r3']
    const { rerender } = render(<View routeKey={routeKey} objectKey="a" rows={rows} />)
    act(() => (document.querySelector('[data-row="r2"]') as HTMLElement).focus())
    rerender(<View routeKey={routeKey} objectKey="b" rows={['x1']} />)
    rerender(<View routeKey={routeKey} objectKey="a" rows={rows} />)
    expect(document.activeElement?.getAttribute('data-row')).toBe('r2')

    act(() => (document.querySelector('[data-row="r3"]') as HTMLElement).focus())
    rerender(<View routeKey={routeKey} objectKey="b" rows={['x1']} />)
    rerender(<View routeKey={routeKey} objectKey="a" rows={['r1', 'r2']} />)
    expect(document.activeElement?.getAttribute('data-row')).toBe('r2')
  })

  test('焦点在别处的输入框里时不抢焦点', () => {
    const routeKey = freshRoute()
    const input = document.createElement('input')
    document.body.appendChild(input)
    const { rerender } = render(<View routeKey={routeKey} objectKey="a" rows={['r1']} />)
    act(() => (document.querySelector('[data-row="r1"]') as HTMLElement).focus())
    rerender(<View routeKey={routeKey} objectKey="b" rows={[]} />)
    act(() => input.focus())
    rerender(<View routeKey={routeKey} objectKey="a" rows={['r1']} />)
    expect(document.activeElement).toBe(input)
    input.remove()
  })

  test('第一次打开的对象不移动焦点', () => {
    const routeKey = freshRoute()
    render(<View routeKey={routeKey} objectKey="a" rows={['r1']} />)
    expect(document.activeElement).toBe(document.body)
  })
})
