// 退出收尾：先关窗，再等排队中的邮件发完；查不到就不等。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const daemonRead = vi.hoisted(() => vi.fn())
vi.mock('../../src/electron/main/daemon_api', () => ({ daemonRead }))
const finishSecretClears = vi.hoisted(() => vi.fn<() => Promise<void>>())
vi.mock('../../src/electron/main/secret_clear', () => ({ finishSecretClears }))

const windows: Array<{ isDestroyed(): boolean; close: ReturnType<typeof vi.fn> }> = []
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => windows } }))

import { finishPendingWorkBeforeQuit } from '../../src/electron/main/quit_drain'

const NOW = Date.parse('2026-12-10T08:00:00.000Z')
const item = (status: string, inMs: number): object => ({
  schedule_id: status,
  status,
  send_at: new Date(NOW + inMs).toISOString()
})

function track(promise: Promise<void>): () => boolean {
  let done = false
  void promise.then(() => (done = true))
  return () => done
}

beforeEach(() => {
  vi.useFakeTimers({ now: NOW })
  windows.length = 0
  daemonRead.mockReset()
  finishSecretClears.mockReset().mockResolvedValue()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})
afterEach(() => vi.useRealTimers())

describe('finishPendingWorkBeforeQuit', () => {
  test('没有排队的邮件：查一次就结束', async () => {
    daemonRead.mockResolvedValue({ items: [] })
    await finishPendingWorkBeforeQuit()
    expect(daemonRead).toHaveBeenCalledTimes(1)
    expect(daemonRead.mock.calls[0][0]).toBe('/email/send')
  })

  test('查询失败：不等，直接结束', async () => {
    daemonRead.mockRejectedValue(new Error('down'))
    await finishPendingWorkBeforeQuit()
    expect(daemonRead).toHaveBeenCalledTimes(1)
  })

  test('等到排队和正在发的信都有了结果', async () => {
    daemonRead.mockImplementation(async () => {
      const elapsed = Date.now() - NOW
      if (elapsed < 8_000) return { items: [item('pending', 8_000)] }
      if (elapsed < 11_000) return { items: [item('sending', 8_000)] }
      return { items: [] }
    })
    const done = track(finishPendingWorkBeforeQuit())
    await vi.advanceTimersByTimeAsync(10_500)
    expect(done()).toBe(false)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(done()).toBe(true)
  })

  test('到点后一直没有结果：等满 15 秒就放行', async () => {
    daemonRead.mockResolvedValue({ items: [item('sending', 2_000)] })
    const done = track(finishPendingWorkBeforeQuit())
    await vi.advanceTimersByTimeAsync(16_500)
    expect(done()).toBe(false)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(done()).toBe(true)
  })

  test('先关窗，窗口关完并留出请求到达的时间后才查询', async () => {
    let destroyed = false
    const close = vi.fn(() => setTimeout(() => (destroyed = true), 300))
    windows.push({ isDestroyed: () => destroyed, close })
    daemonRead.mockResolvedValue({ items: [] })

    const done = track(finishPendingWorkBeforeQuit())
    expect(close).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(700)
    expect(daemonRead).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(300)
    expect(daemonRead).toHaveBeenCalledTimes(1)
    expect(done()).toBe(true)
  })
  test('关窗之后等密钥清除做完，才往下走；没有窗口时也等', async () => {
    let release = (): void => {}
    finishSecretClears.mockReturnValue(new Promise((resolve) => (release = resolve)))
    daemonRead.mockResolvedValue({ items: [] })
    const done = track(finishPendingWorkBeforeQuit())
    await vi.advanceTimersByTimeAsync(1_000)
    expect(daemonRead).not.toHaveBeenCalled()
    release()
    await vi.advanceTimersByTimeAsync(0)
    expect(done()).toBe(true)
  })
})
