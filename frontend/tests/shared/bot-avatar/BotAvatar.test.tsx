// @vitest-environment happy-dom
//
// BotAvatar 组件契约：静态档不起任何定时器、不眨眼；动画档只在「显式 animated 且没有减少动效」时动。
// 全局 setup 强制减少动效（tests/setup.ts），测动画档时覆盖 matchMedia。

import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { BotAvatar } from '../../../src/shared/bot-avatar/BotAvatar'
import { BOT_AVATAR_EXPRESSIONS } from '../../../src/shared/bot-avatar/looks'
import { BOT_AVATAR_SHAPES } from '../../../src/shared/bot-avatar/shapes'

// 素材自己把旧视线缓动到新视线，画面要过几帧才变；这里直接看交给它的视线
const faces = vi.hoisted((): { yaw: number; pitch: number }[] => [])
vi.mock('@meowsora/bloub-react', async (load) => {
  const real = await load<typeof import('@meowsora/bloub-react')>()
  return {
    ...real,
    BloubBot: (props: React.ComponentProps<typeof real.BloubBot>) => {
      if (typeof props.expression === 'object') faces.push(props.expression.gaze)
      return <real.BloubBot {...props} />
    }
  }
})
const lastFace = (): { yaw: number; pitch: number } => faces[faces.length - 1]

const LOOK = { shape: 'circle', color: 'blue' } as const

function allowMotion(): void {
  vi.stubGlobal(
    'matchMedia',
    (query: string) =>
      ({
        matches: false,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {}
      }) as unknown as MediaQueryList
  )
}

const svgOf = (el: HTMLElement): string => el.querySelector('svg')?.innerHTML ?? ''

/** SVG 里的 id 每个实例都不同，比较画面时去掉 */
function drawing(el: HTMLElement): string {
  return svgOf(el).replace(/(id="|url\(#|href="#)[^")]+/g, '$1')
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('静态档', () => {
  test('不起定时器、不排动画帧、不监听指针', () => {
    allowMotion()
    const spies = [
      vi.spyOn(window, 'setTimeout'),
      vi.spyOn(window, 'setInterval'),
      vi.spyOn(window, 'requestAnimationFrame')
    ]
    const listen = vi.spyOn(window, 'addEventListener')
    render(<BotAvatar look={LOOK} mouseInteractive />)
    for (const spy of spies) expect(spy).not.toHaveBeenCalled()
    expect(listen.mock.calls.map(([type]) => String(type))).not.toContain('pointermove')
  })

  test('减少动效时 animated 不生效', () => {
    const raf = vi.spyOn(window, 'requestAnimationFrame')
    const { container } = render(<BotAvatar look={LOOK} animated mouseInteractive />)
    expect(container.querySelector('[data-bot-animated="false"]')).not.toBeNull()
    expect(raf).not.toHaveBeenCalled()
  })

  test('14 种形状、8 种表情各画各的', () => {
    const shapes = BOT_AVATAR_SHAPES.map((shape) =>
      drawing(render(<BotAvatar look={{ shape, color: 'blue' }} />).container)
    )
    expect(new Set(shapes).size).toBe(BOT_AVATAR_SHAPES.length)
    const faces = BOT_AVATAR_EXPRESSIONS.map((expression) =>
      drawing(render(<BotAvatar look={{ ...LOOK, expression }} />).container)
    )
    expect(new Set(faces).size).toBe(BOT_AVATAR_EXPRESSIONS.length)
  })

  test.each(['checking', 'waiting', 'error'] as const)('%s 换一张脸，静帧也分得出来', (state) => {
    const rest = drawing(render(<BotAvatar look={LOOK} />).container)
    expect(drawing(render(<BotAvatar look={LOOK} state={state} />).container)).not.toBe(rest)
  })
})

describe('动画档', () => {
  test('眼睛跟随整个窗口里的指针，卸载后不再监听；触摸不算', async () => {
    allowMotion()
    const remove = vi.spyOn(window, 'removeEventListener')
    const { container, unmount } = render(<BotAvatar look={LOOK} animated mouseInteractive />)
    expect(container.querySelector('[data-bot-animated="true"]')).not.toBeNull()
    fireEvent.pointerMove(window, { clientX: 0, clientY: 700, pointerType: 'touch' })
    expect(lastFace()).toEqual(expect.objectContaining({ yaw: 12, pitch: 9 }))
    fireEvent.pointerMove(window, {
      clientX: window.innerWidth,
      clientY: window.innerHeight,
      pointerType: 'mouse'
    })
    expect(lastFace().yaw).toBeGreaterThan(20)
    expect(lastFace().pitch).toBeLessThan(0)
    unmount()
    expect(remove.mock.calls.map(([type]) => String(type))).toContain('pointermove')
  })
})

describe('无障碍', () => {
  test('有 title 时是具名图片，没有时对无障碍树隐藏', () => {
    const named = render(<BotAvatar look={LOOK} title="AI 助手" />)
    expect(named.getByRole('img', { name: 'AI 助手' })).toBeTruthy()
    named.unmount()
    const { container } = render(<BotAvatar look={LOOK} />)
    expect(container.firstElementChild?.getAttribute('aria-hidden')).toBe('true')
  })
})

describe('毛绒款', () => {
  test('贴图画出来之前先画同色剪影，扁平款没有', async () => {
    const flat = render(<BotAvatar look={LOOK} />)
    expect(flat.container.querySelector('[data-bot-silhouette]')).toBeNull()
    flat.unmount()
    const { container } = render(<BotAvatar look={{ ...LOOK, style: 'plush' }} />)
    expect(container.querySelector('[data-bot-silhouette]')).not.toBeNull()
    await waitFor(() =>
      expect(container.querySelector('[data-bot-plush="loading"]')).not.toBeNull()
    )
    expect(container.querySelector('[data-bot-silhouette]')).not.toBeNull()
  })
})
