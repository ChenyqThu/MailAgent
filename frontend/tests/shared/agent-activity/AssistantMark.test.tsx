// @vitest-environment happy-dom
//
// 助手标记：八种状态、尺寸、循环认领、减少动效、autoRest、纯文本。
// BotAvatar 换成只记录属性的桩：这里验证的是标记交给它什么，不是头像本身（它有自己的测试）。

import { afterEach, beforeAll, describe, expect, test, vi } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'

import i18n from '@shared/i18n'
import { AssistantMark } from '@shared/agent-activity/AssistantMark'
import {
  __resetAssistantIdentity,
  primeAssistantIdentity
} from '@shared/assistant/assistantIdentity'
import { SharedMotionContext, defaultMotionEnv } from '@shared/agent-activity/motion-env'
import type { AssistantState, SharedMotionEnv } from '@shared/agent-activity/types'

vi.mock('@shared/bot-avatar/BotAvatar', () => ({
  BotAvatar: ({
    look,
    state,
    animated
  }: {
    look: { shape: string }
    state: string
    animated?: boolean
  }) => (
    <span
      data-testid="bot"
      data-shape={look.shape}
      data-bot-state={state}
      data-animated={String(!!animated)}
    />
  )
}))

beforeAll(async () => {
  await i18n.changeLanguage('zh-CN')
})

afterEach(() => {
  cleanup()
  __resetAssistantIdentity()
  vi.useRealTimers()
  vi.restoreAllMocks()
})

function withEnv(env: SharedMotionEnv, ui: React.ReactNode): React.JSX.Element {
  return <SharedMotionContext.Provider value={env}>{ui}</SharedMotionContext.Provider>
}

const live = defaultMotionEnv(false)
const reducedEnv = defaultMotionEnv(true)

const STATES: [AssistantState, string][] = [
  ['resting', '休息'],
  ['checking', '查看中'],
  ['running', '执行中'],
  ['drafting', '写稿中'],
  ['waiting', '等我'],
  ['done', '完成'],
  ['stuck', '卡住'],
  ['error', '出错']
]

describe('八种状态', () => {
  test.each(STATES)('%s：data-state、data-visual 和默认的无障碍名称「%s」', (state, name) => {
    render(withEnv(live, <AssistantMark state={state} size={22} />))
    const root = document.querySelector<HTMLElement>('.aa-root')!
    expect(root.dataset.state).toBe(state)
    expect(root.dataset.visual).toBe(state)
    expect(screen.getByRole('img', { name })).toBeTruthy()
  })

  test('四档尺寸：标记框恒等于 size', () => {
    for (const size of [16, 22, 32, 48]) {
      const { unmount } = render(withEnv(live, <AssistantMark state="running" size={size} />))
      const frame = document.querySelector<HTMLElement>('[data-aa-frame]')!
      expect(frame.style.width).toBe(`${size}px`)
      expect(frame.style.height).toBe(`${size}px`)
      unmount()
    }
  })

  test('label：显示状态文字，并作无障碍名称；不传就沉默', () => {
    const { rerender } = render(withEnv(live, <AssistantMark state="running" size={22} />))
    expect(document.querySelector('.truncate')).toBeNull()
    rerender(withEnv(live, <AssistantMark state="running" size={22} label="正在读邮件" />))
    expect(screen.getByRole('img', { name: '正在读邮件' })).toBeTruthy()
    expect(screen.getAllByText('正在读邮件').length).toBeGreaterThan(0)
  })

  test.each([
    [22, 3, '3'],
    [22, 120, '99+'],
    [16, 3, '']
  ] as [number, number, string][])(
    '等我：size %i、count %i 时圆点里是「%s」（16 只有圆点，超过 99 显示 99+）',
    (size, count, expected) => {
      render(withEnv(live, <AssistantMark state="waiting" size={size} count={count} />))
      expect(document.querySelector('[data-aa-dot]')!.textContent).toBe(expected)
    }
  )

  test('来自数据的 label 按纯文本显示，不解析 HTML', () => {
    const hostile = '<b>粗</b><img src=x onerror=alert(1)>'
    const { container } = render(
      withEnv(live, <AssistantMark state="error" size={22} label={hostile} />)
    )
    expect(screen.getAllByText(hostile).length).toBeGreaterThan(0)
    expect(container.querySelector('b')).toBeNull()
    expect(container.querySelector('img')).toBeNull()
  })
})

describe('画谁的形象', () => {
  const src = `data:image/webp;base64,${'A'.repeat(24)}`

  test('不传 look 时用助手自己设置的形象；传了就用传的', () => {
    primeAssistantIdentity({ name: null, avatar: { type: 'bot', shape: 'octopus', color: 'pink' } })
    const { rerender } = render(withEnv(live, <AssistantMark state="running" size={32} />))
    expect(screen.getByTestId('bot').dataset.shape).toBe('octopus')
    rerender(
      withEnv(
        live,
        <AssistantMark state="running" size={32} look={{ shape: 'cloud', color: 'blue' }} />
      )
    )
    expect(screen.getByTestId('bot').dataset.shape).toBe('cloud')
  })

  test('助手用上传的图片：画图片；没有动画可放，不去抢正在动的标记的循环', () => {
    primeAssistantIdentity({ name: null, avatar: { type: 'image', data: src } })
    let now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 10))
    render(
      withEnv(
        live,
        <>
          <AssistantMark state="running" size={32} look={{ shape: 'cloud', color: 'blue' }} />
          <span data-testid="image">
            <AssistantMark state="running" size={32} />
          </span>
        </>
      )
    )
    const image = screen.getByTestId('image')
    expect(image.querySelector('[data-testid="bot"]')).toBeNull()
    expect(image.querySelector('img')?.getAttribute('src')).toBe(src)
    expect(image.querySelector<HTMLElement>('.aa-root')!.dataset.loop).toBe('false')
    expect(screen.getByTestId('bot').dataset.animated).toBe('true')
  })

  test.each(STATES)('上传的图片，%s：只有等我画圆点、出错画感叹号，其余什么都不画', (state) => {
    primeAssistantIdentity({ name: null, avatar: { type: 'image', data: src } })
    const { container } = render(withEnv(live, <AssistantMark state={state} size={32} />))
    expect(container.querySelector('[data-aa-dot]') !== null).toBe(state === 'waiting')
    expect(container.querySelector('[data-aa-bang]') !== null).toBe(state === 'error')
    expect(container.querySelector('svg') !== null).toBe(state === 'error')
  })
})

describe('循环认领', () => {
  test('单独一个标记拿到循环：data-loop 为真，头像在动', () => {
    render(withEnv(live, <AssistantMark state="running" size={32} />))
    expect(document.querySelector<HTMLElement>('.aa-root')!.dataset.loop).toBe('true')
    const bot = screen.getByTestId('bot')
    expect(bot.dataset.animated).toBe('true')
    expect(bot.dataset.botState).toBe('running')
  })

  test('同屏两个都想循环：只有最晚认领的在循环，另一个按静帧渲染', () => {
    let now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 10))
    render(
      withEnv(
        live,
        <>
          <span data-testid="first">
            <AssistantMark state="running" size={22} />
          </span>
          <span data-testid="second">
            <AssistantMark state="running" size={22} />
          </span>
        </>
      )
    )
    const loopOf = (id: string): string | undefined =>
      screen.getByTestId(id).querySelector<HTMLElement>('.aa-root')!.dataset.loop
    expect(loopOf('first')).toBe('false')
    expect(loopOf('second')).toBe('true')
    expect(screen.getAllByTestId('bot').map((b) => b.dataset.animated)).toEqual(['false', 'true'])
  })

  test('still 的标记不认领：先挂载的循环标记不会被抢走', () => {
    let now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 10))
    render(
      withEnv(
        live,
        <>
          <span data-testid="loop">
            <AssistantMark state="running" size={22} />
          </span>
          <span data-testid="still">
            <AssistantMark state="running" size={22} still />
          </span>
        </>
      )
    )
    expect(screen.getByTestId('loop').querySelector<HTMLElement>('.aa-root')!.dataset.loop).toBe(
      'true'
    )
    expect(screen.getByTestId('still').querySelector<HTMLElement>('.aa-root')!.dataset.loop).toBe(
      'false'
    )
  })

  test('减少动效：不认领循环，先挂载的循环标记不会被抢走', () => {
    let now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 10))
    render(
      <>
        {withEnv(
          live,
          <span data-testid="loop">
            <AssistantMark state="running" size={22} />
          </span>
        )}
        {withEnv(
          reducedEnv,
          <span data-testid="reduced">
            <AssistantMark state="running" size={22} />
          </span>
        )}
      </>
    )
    const root = (id: string): HTMLElement =>
      screen.getByTestId(id).querySelector<HTMLElement>('.aa-root')!
    expect(root('loop').dataset.loop).toBe('true')
    expect(root('reduced').dataset.loop).toBe('false')
    expect(root('reduced').dataset.reduced).toBe('true')
  })
})

describe('循环认领只让活动状态参与', () => {
  const rootOf = (id: string): HTMLElement =>
    screen.getByTestId(id).querySelector<HTMLElement>('.aa-root')!
  const bot = (id: string): HTMLElement =>
    screen.getByTestId(id).querySelector<HTMLElement>('[data-testid="bot"]')!
  const pair = (a: AssistantState, b: AssistantState): React.JSX.Element =>
    withEnv(
      live,
      <>
        <span data-testid="a">
          <AssistantMark state={a} size={22} />
        </span>
        <span data-testid="b">
          <AssistantMark state={b} size={22} />
        </span>
      </>
    )
  const tickClock = (): void => {
    let now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 10))
  }

  test('执行中的标记在循环，之后挂载一个休息中的：执行中的仍在循环，休息中的是静帧', () => {
    tickClock()
    const { rerender } = render(
      withEnv(
        live,
        <span data-testid="a">
          <AssistantMark state="running" size={22} />
        </span>
      )
    )
    expect(rootOf('a').dataset.loop).toBe('true')
    rerender(pair('running', 'resting'))
    expect(rootOf('a').dataset.loop).toBe('true')
    expect(rootOf('b').dataset.loop).toBe('false')
    expect(bot('b').dataset.animated).toBe('false')
  })

  test.each(['resting', 'waiting', 'done', 'stuck', 'error'] as AssistantState[])(
    '%s 单独存在也不循环：静帧，头像不眨眼',
    (state) => {
      render(withEnv(live, <AssistantMark state={state} size={22} />))
      expect(document.querySelector<HTMLElement>('.aa-root')!.dataset.loop).toBe('false')
      const b = screen.getByTestId('bot')
      expect(b.dataset.animated).toBe('false')
    }
  )

  test.each(['checking', 'running', 'drafting'] as AssistantState[])(
    '%s 单独存在时循环',
    (state) => {
      render(withEnv(live, <AssistantMark state={state} size={22} />))
      expect(document.querySelector<HTMLElement>('.aa-root')!.dataset.loop).toBe('true')
    }
  )

  test('两个都是活动状态：后变成活动状态的赢；它变成完成后循环回到前一个', () => {
    tickClock()
    const { rerender } = render(pair('running', 'resting'))
    expect(rootOf('a').dataset.loop).toBe('true')
    expect(rootOf('b').dataset.loop).toBe('false')

    rerender(pair('running', 'drafting'))
    expect(rootOf('a').dataset.loop).toBe('false')
    expect(rootOf('b').dataset.loop).toBe('true')

    rerender(pair('running', 'done'))
    expect(rootOf('a').dataset.loop).toBe('true')
    expect(rootOf('b').dataset.loop).toBe('false')
  })

  test('一个标记从休息变执行中拿到循环，再变等我就让出，自己是静帧', () => {
    tickClock()
    const { rerender } = render(pair('checking', 'resting'))
    expect(rootOf('a').dataset.loop).toBe('true')

    rerender(pair('checking', 'running'))
    expect(rootOf('b').dataset.loop).toBe('true')
    expect(rootOf('a').dataset.loop).toBe('false')

    rerender(pair('checking', 'waiting'))
    expect(rootOf('b').dataset.loop).toBe('false')
    expect(bot('b').dataset.animated).toBe('false')
    expect(rootOf('a').dataset.loop).toBe('true')
  })

  test('autoRest：完成自己回到休息之后不再占着循环（本来也不占）', () => {
    vi.useFakeTimers()
    render(pair('running', 'done'))
    expect(rootOf('a').dataset.loop).toBe('true')
    expect(rootOf('b').dataset.loop).toBe('false')
  })

  test('still 和减少动效下，活动状态也不认领（先挂载的循环标记不被抢）', () => {
    tickClock()
    render(
      withEnv(
        live,
        <>
          <span data-testid="a">
            <AssistantMark state="running" size={22} />
          </span>
          <span data-testid="b">
            <AssistantMark state="drafting" size={22} still />
          </span>
          <span data-testid="c">
            <SharedMotionContext.Provider value={reducedEnv}>
              <AssistantMark state="checking" size={22} />
            </SharedMotionContext.Provider>
          </span>
        </>
      )
    )
    expect(rootOf('a').dataset.loop).toBe('true')
    expect(rootOf('b').dataset.loop).toBe('false')
    expect(rootOf('c').dataset.loop).toBe('false')
  })
})

describe('markLoop: manual（原型、演示页）', () => {
  const manual: SharedMotionEnv = { ...live, markLoop: 'manual' }
  const manualReduced: SharedMotionEnv = { ...reducedEnv, markLoop: 'manual' }
  const loopOf = (id: string): string | undefined =>
    screen.getByTestId(id).querySelector<HTMLElement>('.aa-root')!.dataset.loop
  const two = (env: SharedMotionEnv, bStill = false): React.JSX.Element =>
    withEnv(
      env,
      <>
        <span data-testid="a">
          <AssistantMark state="running" size={22} />
        </span>
        <span data-testid="b">
          <AssistantMark state="running" size={32} still={bStill} />
        </span>
      </>
    )

  test('两个执行中的标记都在循环', () => {
    let now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 10))
    render(two(manual))
    expect(loopOf('a')).toBe('true')
    expect(loopOf('b')).toBe('true')
  })

  test('传 still 的那个不循环，另一个照旧', () => {
    render(two(manual, true))
    expect(loopOf('a')).toBe('true')
    expect(loopOf('b')).toBe('false')
  })

  test('减少动效时都不循环', () => {
    render(two(manualReduced))
    expect(loopOf('a')).toBe('false')
    expect(loopOf('b')).toBe('false')
  })

  test('不占认领注册表：同屏 claim 下的标记照样拿到循环', () => {
    let now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 10))
    render(
      <>
        {withEnv(
          live,
          <span data-testid="claim">
            <AssistantMark state="running" size={22} />
          </span>
        )}
        {withEnv(
          manual,
          <span data-testid="manual">
            <AssistantMark state="running" size={22} />
          </span>
        )}
      </>
    )
    expect(loopOf('claim')).toBe('true')
    expect(loopOf('manual')).toBe('true')
  })
})

describe('alive：不参与循环的状态，头像显式声明才动', () => {
  const manual: SharedMotionEnv = { ...live, markLoop: 'manual' }
  const animated = (): string | undefined => screen.getByTestId('bot').dataset.animated

  test.each([
    ['claim', live],
    ['manual', manual]
  ] as [string, SharedMotionEnv][])('%s：正在循环时头像在动，不用传 alive', (_, env) => {
    render(withEnv(env, <AssistantMark state="running" size={32} />))
    expect(animated()).toBe('true')
  })

  test.each([
    ['claim', live],
    ['manual', manual]
  ] as [string, SharedMotionEnv][])('%s：alive 且休息时头像在动（会眨眼）', (_, env) => {
    render(withEnv(env, <AssistantMark state="resting" size={32} alive />))
    expect(animated()).toBe('true')
  })

  test('claim：alive 但执行中没认领到循环时头像不动', () => {
    let now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => (now += 10))
    render(
      withEnv(
        live,
        <>
          <span data-testid="first">
            <AssistantMark state="running" size={22} alive />
          </span>
          <span data-testid="second">
            <AssistantMark state="running" size={22} />
          </span>
        </>
      )
    )
    const first = screen.getByTestId('first').querySelector<HTMLElement>('[data-testid="bot"]')!
    expect(first.dataset.animated).toBe('false')
  })

  test.each(['resting', 'running'] as AssistantState[])(
    '%s：alive 加 still、alive 加减少动效时都不动',
    (state) => {
      const { unmount } = render(
        withEnv(live, <AssistantMark state={state} size={32} alive still />)
      )
      expect(animated()).toBe('false')
      unmount()
      render(withEnv(reducedEnv, <AssistantMark state={state} size={32} alive />))
      expect(animated()).toBe('false')
    }
  )
})

describe('autoRest', () => {
  test('完成停留 doneHold 之后回到休息，并调用 onRest', () => {
    vi.useFakeTimers()
    const onRest = vi.fn()
    render(withEnv(live, <AssistantMark state="done" size={22} autoRest onRest={onRest} />))
    const root = document.querySelector<HTMLElement>('.aa-root')!
    expect(root.dataset.visual).toBe('done')
    act(() => {
      vi.advanceTimersByTime(live.mark.doneHold - 1)
    })
    expect(root.dataset.visual).toBe('done')
    expect(onRest).not.toHaveBeenCalled()
    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(root.dataset.visual).toBe('resting')
    expect(root.dataset.state).toBe('done')
    expect(onRest).toHaveBeenCalledTimes(1)
  })

  test('慢放时停留相应变长', () => {
    vi.useFakeTimers()
    const env: SharedMotionEnv = { ...live, speed: 0.5 }
    render(withEnv(env, <AssistantMark state="done" size={22} autoRest />))
    const root = document.querySelector<HTMLElement>('.aa-root')!
    act(() => {
      vi.advanceTimersByTime(live.mark.doneHold * 2 - 1)
    })
    expect(root.dataset.visual).toBe('done')
    act(() => {
      vi.advanceTimersByTime(1)
    })
    expect(root.dataset.visual).toBe('resting')
  })

  test('不开 autoRest 时一直停在完成', () => {
    vi.useFakeTimers()
    render(withEnv(live, <AssistantMark state="done" size={22} />))
    act(() => {
      vi.advanceTimersByTime(60_000)
    })
    expect(document.querySelector<HTMLElement>('.aa-root')!.dataset.visual).toBe('done')
  })

  test('离开完成再回来：重新计时', () => {
    vi.useFakeTimers()
    const { rerender } = render(withEnv(live, <AssistantMark state="done" size={22} autoRest />))
    act(() => {
      vi.advanceTimersByTime(live.mark.doneHold)
    })
    expect(document.querySelector<HTMLElement>('.aa-root')!.dataset.visual).toBe('resting')
    rerender(withEnv(live, <AssistantMark state="running" size={22} autoRest />))
    rerender(withEnv(live, <AssistantMark state="done" size={22} autoRest />))
    expect(document.querySelector<HTMLElement>('.aa-root')!.dataset.visual).toBe('done')
  })
})
