// 退出收尾：先关窗，撤回按规则排队的邮件，再等人批准的排队邮件发完；查不到或撤回不成就不等。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const daemonRead = vi.hoisted(() => vi.fn())
const daemonRequest = vi.hoisted(() => vi.fn())
vi.mock('../../src/electron/main/daemon_api', () => ({ daemonRead, daemonRequest }))
const finishSecretClears = vi.hoisted(() => vi.fn<() => Promise<void>>())
vi.mock('../../src/electron/main/secret_clear', () => ({ finishSecretClears }))

const windows: Array<{ isDestroyed(): boolean; close: ReturnType<typeof vi.fn> }> = []
vi.mock('electron', () => ({ BrowserWindow: { getAllWindows: () => windows } }))

import { finishPendingWorkBeforeQuit } from '../../src/electron/main/quit_drain'

const NOW = Date.parse('2026-12-10T08:00:00.000Z')
const item = (status: string, inMs: number, releaseBasis = 'human'): object => ({
  schedule_id: `${status}-${releaseBasis}`,
  status,
  send_at: new Date(NOW + inMs).toISOString(),
  release_basis: releaseBasis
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
  daemonRequest.mockReset().mockResolvedValue({ cancelled: 0 })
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

  test('撤回成功、有人批准的信在排队：先撤回再查，等它发完，不等排队中的被放行信', async () => {
    const order: string[] = []
    daemonRequest.mockImplementation(async () => {
      order.push('cancel')
      return { cancelled: 1 }
    })
    daemonRead.mockImplementation(async () => {
      order.push('read')
      const elapsed = Date.now() - NOW
      // 撤回之后又冒出一封还在排队的被放行信：不等它，不拖长退出。
      const released = item('pending', 1_000, 'rule')
      if (elapsed < 5_000) return { items: [released, item('pending', 5_000)] }
      return { items: [released] }
    })
    const done = track(finishPendingWorkBeforeQuit())
    await vi.advanceTimersByTimeAsync(4_500)
    expect(done()).toBe(false)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(done()).toBe(true)
    expect(order[0]).toBe('cancel')
    expect(daemonRequest).toHaveBeenCalledTimes(1)
    expect(daemonRequest).toHaveBeenCalledWith(
      'POST',
      '/email/send/cancel-releases',
      expect.objectContaining({ body: { reason: 'app_quit' } })
    )
  })

  test('撤回成功、只剩排队中的被放行信：不等，查一次就结束', async () => {
    daemonRequest.mockResolvedValue({ cancelled: 2 })
    daemonRead.mockResolvedValue({ items: [item('pending', 1_000, 'task_grant')] })
    const done = track(finishPendingWorkBeforeQuit())
    await vi.advanceTimersByTimeAsync(0)
    expect(done()).toBe(true)
    expect(daemonRequest).toHaveBeenCalledTimes(1)
    expect(daemonRead).toHaveBeenCalledTimes(1)
  })

  test('撤回成功、被放行的信已在发：撤不回，等到它有结果', async () => {
    daemonRequest.mockResolvedValue({ cancelled: 0 })
    daemonRead.mockImplementation(async () =>
      Date.now() - NOW < 4_000 ? { items: [item('sending', 1_000, 'rule')] } : { items: [] }
    )
    const done = track(finishPendingWorkBeforeQuit())
    await vi.advanceTimersByTimeAsync(3_500)
    expect(done()).toBe(false)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(done()).toBe(true)
  })

  test('撤回第一次失败、重试成功：照常查询并等待', async () => {
    daemonRequest.mockRejectedValueOnce(new Error('down')).mockResolvedValueOnce({ cancelled: 0 })
    daemonRead.mockImplementation(async () =>
      Date.now() - NOW < 3_000 ? { items: [item('pending', 3_000)] } : { items: [] }
    )
    const done = track(finishPendingWorkBeforeQuit())
    await vi.advanceTimersByTimeAsync(2_000)
    expect(done()).toBe(false)
    expect(daemonRequest).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1_500)
    expect(done()).toBe(true)
  })

  test('撤回两次都失败：不查队列，不进入等待，直接结束', async () => {
    daemonRequest.mockRejectedValue(new Error('down'))
    daemonRead.mockResolvedValue({ items: [item('pending', 8_000)] })
    const done = track(finishPendingWorkBeforeQuit())
    await vi.advanceTimersByTimeAsync(0)
    expect(done()).toBe(true)
    expect(daemonRequest).toHaveBeenCalledTimes(2)
    expect(daemonRead).not.toHaveBeenCalled()
  })
})
