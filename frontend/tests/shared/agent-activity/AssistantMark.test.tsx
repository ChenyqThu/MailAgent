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

describe('循环', () => {
  const rootOf = (id: string): HTMLElement =>
    screen.getByTestId(id).querySelector<HTMLElement>('.aa-root')!
  const bot = (id: string): HTMLElement =>
    screen.getByTestId(id).querySelector<HTMLElement>('[data-testid="bot"]')!

  test('同屏几个都在工作：几个都在动', () => {
    render(
      withEnv(
        live,
        <>
          <span data-testid="a">
            <AssistantMark state="running" size={16} />
          </span>
          <span data-testid="b">
            <AssistantMark state="checking" size={22} />
          </span>
          <span data-testid="c">
            <AssistantMark state="drafting" size={32} />
          </span>
        </>
      )
    )
    for (const id of ['a', 'b', 'c']) {
      expect(rootOf(id).dataset.loop).toBe('true')
      expect(bot(id).dataset.animated).toBe('true')
    }
    expect(bot('a').dataset.botState).toBe('running')
  })

  test.each(['resting', 'waiting', 'done', 'stuck', 'error'] as AssistantState[])(
    '%s 不循环：静帧，头像不眨眼',
    (state) => {
      render(
        <span data-testid="a">{withEnv(live, <AssistantMark state={state} size={22} />)}</span>
      )
      expect(rootOf('a').dataset.loop).toBe('false')
      expect(bot('a').dataset.animated).toBe('false')
    }
  )

  test('still 和减少动效时不循环，不影响旁边的', () => {
    render(
      <>
        <span data-testid="loop">
          {withEnv(live, <AssistantMark state="running" size={22} />)}
        </span>
        <span data-testid="still">
          {withEnv(live, <AssistantMark state="running" size={22} still />)}
        </span>
        <span data-testid="reduced">
          {withEnv(reducedEnv, <AssistantMark state="running" size={22} />)}
        </span>
      </>
    )
    expect(rootOf('loop').dataset.loop).toBe('true')
    expect(rootOf('still').dataset.loop).toBe('false')
    expect(rootOf('reduced').dataset.loop).toBe('false')
    expect(rootOf('reduced').dataset.reduced).toBe('true')
  })
})

describe('alive：不参与循环的状态，头像显式声明才动', () => {
  const animated = (): string | undefined => screen.getByTestId('bot').dataset.animated

  test('正在循环时头像在动，不用传 alive', () => {
    render(withEnv(live, <AssistantMark state="running" size={32} />))
    expect(animated()).toBe('true')
  })

  test('alive 且休息时头像在动（会眨眼）', () => {
    render(withEnv(live, <AssistantMark state="resting" size={32} alive />))
    expect(animated()).toBe('true')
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
