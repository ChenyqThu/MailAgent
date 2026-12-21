// 在场感知：枚举推导、上报时机、请求体（S4）、开关。electron 全部打桩，不读任何系统输入内容。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const pm = vi.hoisted(() => {
  const handlers = new Map<string, Array<() => void>>()
  return {
    idle: 'active' as 'active' | 'idle' | 'locked' | 'unknown',
    handlers,
    getSystemIdleState: vi.fn(),
    on: vi.fn((evt: string, cb: () => void) => {
      handlers.set(evt, [...(handlers.get(evt) ?? []), cb])
    }),
    removeListener: vi.fn((evt: string, cb: () => void) => {
      handlers.set(
        evt,
        (handlers.get(evt) ?? []).filter((h) => h !== cb)
      )
    })
  }
})

vi.mock('electron', () => ({
  powerMonitor: {
    getSystemIdleState: pm.getSystemIdleState,
    on: pm.on,
    removeListener: pm.removeListener
  }
}))

import {
  AWAY_IDLE_SECONDS,
  derivePresence,
  registerPresence
} from '../../src/electron/main/presence'

function emit(evt: string): void {
  for (const h of pm.handlers.get(evt) ?? []) h()
}

describe('derivePresence', () => {
  test.each([
    ['active', false, 'at_desk'],
    ['idle', false, 'away'],
    ['locked', false, 'away'],
    ['unknown', false, null],
    ['active', true, 'away'],
    ['idle', true, 'away'],
    ['locked', true, 'away'],
    ['unknown', true, 'away']
  ] as const)('%s / suspended=%s -> %s', (idle, suspended, expected) => {
    expect(derivePresence(idle, suspended)).toBe(expected)
  })
})

describe('registerPresence', () => {
  let settings: Record<string, unknown> | null
  let fetchMock: ReturnType<typeof vi.fn>
  const posts = (): Array<{ url: string; init: RequestInit }> =>
    fetchMock.mock.calls
      .filter(([url]) => String(url).endsWith('/api/assistant/presence'))
      .map(([url, init]) => ({ url: String(url), init: init as RequestInit }))
  const states = (): unknown[] => posts().map((p) => JSON.parse(String(p.init.body)))

  beforeEach(() => {
    vi.useFakeTimers()
    pm.handlers.clear()
    pm.removeListener.mockClear()
    pm.idle = 'active'
    pm.getSystemIdleState.mockReset().mockImplementation(() => pm.idle)
    settings = { presence_enabled: true }
    fetchMock = vi.fn(async (url: string) => {
      if (String(url).endsWith('/api/assistant/settings')) {
        if (settings === null) throw new Error('backend down')
        return { ok: true, json: async () => ({ data: settings }) }
      }
      return { ok: true, json: async () => ({}) }
    })
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const start = async (onSseEvent?: (l: (p: unknown) => void) => () => void) => {
    const stop = registerPresence({
      resolveApiPort: () => 18200,
      onSseEvent,
      fetchImpl: fetchMock as never
    })
    await vi.advanceTimersByTimeAsync(0)
    return stop
  }

  test('启动即上报一次；请求体整个等于 {state}，只访问本机', async () => {
    const stop = await start()
    expect(posts()).toHaveLength(1)
    expect(posts()[0].url).toBe('http://127.0.0.1:18200/api/assistant/presence')
    expect(posts()[0].init.method).toBe('POST')
    expect(posts()[0].init.body).toBe('{"state":"at_desk"}')
    expect(pm.getSystemIdleState).toHaveBeenCalledWith(AWAY_IDLE_SECONDS)
    stop()
  })

  test('状态变化立即上报；没变化时 30 秒检查不重复上报，60 秒心跳照发', async () => {
    const stop = await start()
    await vi.advanceTimersByTimeAsync(30_000)
    expect(states()).toEqual([{ state: 'at_desk' }])
    await vi.advanceTimersByTimeAsync(30_000)
    expect(states()).toEqual([{ state: 'at_desk' }, { state: 'at_desk' }])

    pm.idle = 'idle'
    await vi.advanceTimersByTimeAsync(30_000)
    expect(states().at(-1)).toEqual({ state: 'away' })
    expect(states()).toHaveLength(3)
    stop()
  })

  test('锁屏、解锁、休眠、唤醒事件立即重算；锁屏事件时系统仍报 active 也算离开', async () => {
    const stop = await start()
    emit('lock-screen')
    expect(states().at(-1)).toEqual({ state: 'away' })
    emit('unlock-screen')
    expect(states().at(-1)).toEqual({ state: 'at_desk' })
    emit('suspend')
    expect(states().at(-1)).toEqual({ state: 'away' })
    emit('resume')
    expect(states().at(-1)).toEqual({ state: 'at_desk' })
    stop()
  })

  test('idle 状态为 unknown 时不上报', async () => {
    pm.idle = 'unknown'
    const stop = await start()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(posts()).toHaveLength(0)
    stop()
  })

  test('设置里关掉后不再计算也不上报，重新打开后恢复', async () => {
    const stop = await start()
    expect(posts()).toHaveLength(1)
    settings = { presence_enabled: false }
    await vi.advanceTimersByTimeAsync(60_000)
    const before = posts().length
    pm.getSystemIdleState.mockClear()
    pm.idle = 'idle'
    emit('lock-screen')
    await vi.advanceTimersByTimeAsync(120_000)
    expect(posts()).toHaveLength(before)
    expect(pm.getSystemIdleState).not.toHaveBeenCalled()

    settings = { presence_enabled: true }
    await vi.advanceTimersByTimeAsync(60_000)
    expect(states().at(-1)).toEqual({ state: 'away' })
    stop()
  })

  test('收到 assistant.changed scope=settings 立即重读设置；其他 scope 不读', async () => {
    let sse: ((p: unknown) => void) | undefined
    const stop = await start((l) => {
      sse = l
      return () => {}
    })
    const settingsCalls = (): number =>
      fetchMock.mock.calls.filter(([u]) => String(u).endsWith('/settings')).length
    const n = settingsCalls()
    sse?.({ event_type: 'assistant.changed', data: { scope: 'brief' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(settingsCalls()).toBe(n)

    settings = { presence_enabled: false }
    sse?.({ event_type: 'assistant.changed', data: { scope: 'settings' } })
    await vi.advanceTimersByTimeAsync(0)
    expect(settingsCalls()).toBe(n + 1)
    const before = posts().length
    emit('lock-screen')
    expect(posts()).toHaveLength(before)
    stop()
  })

  test('后端没起来时按缺省值（开）运行，上报失败不抛错也不重试', async () => {
    settings = null
    fetchMock.mockImplementation(async (url: string) => {
      if (String(url).endsWith('/presence')) throw new Error('refused')
      throw new Error('backend down')
    })
    const stop = await start()
    expect(posts()).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(posts()).toHaveLength(1)
    stop()
  })

  test('停止后清定时器、摘掉电源事件监听', async () => {
    const stop = await start()
    stop()
    const before = posts().length
    await vi.advanceTimersByTimeAsync(180_000)
    emit('lock-screen')
    expect(posts()).toHaveLength(before)
    expect(pm.removeListener).toHaveBeenCalledTimes(4)
  })

  test('源码不引用前台应用、窗口标题、键鼠输入相关接口', async () => {
    const { readFileSync } = await import('node:fs')
    const src = readFileSync('src/electron/main/presence.ts', 'utf8')
    for (const word of ['desktopCapturer', 'getCursorScreenPoint', 'activeWindow', 'getTitle', 'systemPreferences']) {
      expect(src).not.toContain(word)
    }
  })
})
