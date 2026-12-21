// 实时观看（阶段 3 契约第 11 节）：点了以后的三个分支，以及网页版只留浏览器入口。

import { beforeEach, describe, expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ ipc: true, openBrowserTab: vi.fn() }))
vi.mock('@shared/ipc/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/ipc/client')>()),
  canInvokeElectronIpc: () => mocks.ipc
}))
vi.mock('@shared/state/tab-workspace-bridge', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/state/tab-workspace-bridge')>()),
  openBrowserTab: mocks.openBrowserTab
}))

import {
  liveWatchAction,
  watchLive,
  watchableLive
} from '@shared/components/matters/assistant/liveWatch'
import {
  IDLE_COMPUTER_USE_ACTIVITY,
  type ComputerUseActivityState
} from '@shared/computerUseOverlayContract'
import { useManagedBrowserUi } from '@shared/state/managed-browser-ui'

const active = (surface: 'browser' | 'desktop'): ComputerUseActivityState => ({
  ...IDLE_COMPUTER_USE_ACTIVITY,
  active: true,
  runId: 'r1',
  surface
})

beforeEach(() => {
  mocks.ipc = true
  mocks.openBrowserTab.mockReset()
  useManagedBrowserUi.setState({ activity: IDLE_COMPUTER_USE_ACTIVITY })
})

describe('liveWatchAction', () => {
  test('活动中且表面是浏览器：打开内置浏览器', () => {
    expect(liveWatchAction('browser', active('browser'), true)).toBe('open-browser')
    expect(liveWatchAction('computer', active('browser'), true)).toBe('open-browser')
  })

  test('活动中且表面是桌面：弹小卡', () => {
    expect(liveWatchAction('computer', active('desktop'), true)).toBe('peek')
  })

  test('已经结束：什么也不做', () => {
    expect(liveWatchAction('computer', IDLE_COMPUTER_USE_ACTIVITY, true)).toBe('none')
    expect(liveWatchAction('browser', { ...active('browser'), active: false }, true)).toBe('none')
  })

  test('网页版：活动永远是空闲，浏览器类直接打开，电脑类没有入口', () => {
    expect(liveWatchAction('browser', IDLE_COMPUTER_USE_ACTIVITY, false)).toBe('open-browser')
    expect(liveWatchAction('computer', IDLE_COMPUTER_USE_ACTIVITY, false)).toBe('none')
  })
})

describe('watchLive', () => {
  test('浏览器表面：打开内置浏览器标签', () => {
    useManagedBrowserUi.setState({ activity: active('browser') })
    expect(watchLive('computer')).toBe('open-browser')
    expect(mocks.openBrowserTab).toHaveBeenCalledTimes(1)
  })

  test('桌面表面：只返回 peek，不打开浏览器', () => {
    useManagedBrowserUi.setState({ activity: active('desktop') })
    expect(watchLive('computer')).toBe('peek')
    expect(mocks.openBrowserTab).not.toHaveBeenCalled()
  })

  test('已经结束：不做事', () => {
    expect(watchLive('computer')).toBe('none')
    expect(mocks.openBrowserTab).not.toHaveBeenCalled()
  })

  test('网页版点浏览器类：直接打开内置浏览器', () => {
    mocks.ipc = false
    expect(watchLive('browser')).toBe('open-browser')
    expect(mocks.openBrowserTab).toHaveBeenCalledTimes(1)
  })
})

describe('watchableLive', () => {
  test('网页版去掉电脑类，桌面应用原样保留', () => {
    expect(watchableLive(undefined)).toBeUndefined()
    expect(watchableLive('computer')).toBe('computer')
    mocks.ipc = false
    expect(watchableLive('computer')).toBeUndefined()
    expect(watchableLive('browser')).toBe('browser')
  })
})
