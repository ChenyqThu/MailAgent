// 托盘弹窗「需要我」分段的测试公用件：假的 ipc、假的后端、能抓到牌堆实例的 store 包装。
// 数据全部虚构。

import { vi } from 'vitest'

import type { DecisionDeckStore, DecisionItemDto } from '../../../src/shared/decisions/types'
import { listData } from '../../shared/decisions/fixtures'

export interface FakeIpc {
  invoke: ReturnType<typeof vi.fn>
  on: ReturnType<typeof vi.fn>
  /** 模拟主进程发 tray:opened；payload 缺省表示没有载荷 */
  open(payload?: { focus?: string }): void
}

export function installIpc(): FakeIpc {
  const handlers = new Set<(...args: unknown[]) => void>()
  const ipc: FakeIpc = {
    invoke: vi.fn(async () => ({ ok: true })),
    on: vi.fn((channel: string, fn: (...args: unknown[]) => void) => {
      if (channel === 'tray:opened') handlers.add(fn)
      return () => handlers.delete(fn)
    }),
    open(payload) {
      // 真实的 ipcRenderer.on 回调第一个参数是事件对象，载荷在第二个
      for (const fn of [...handlers]) {
        if (payload === undefined) fn({})
        else fn({}, payload)
      }
    }
  }
  ;(window as unknown as { electron?: unknown }).electron = { ipcRenderer: ipc }
  return ipc
}

export function removeIpc(): void {
  delete (window as unknown as { electron?: unknown }).electron
}

/** 撤掉 installBackend 装的假 fetch */
export function removeBackend(): void {
  vi.unstubAllGlobals()
}

export interface FakeBackend {
  fetch: ReturnType<typeof vi.fn<typeof fetch>>
  setDecisions(items: readonly DecisionItemDto[]): void
  /** 让决策接口失败；缺省不失败 */
  failDecisions(fail: boolean): void
  setRunning(count: number): void
  /** 让「助手正在做」的接口失败；缺省不失败 */
  failRunning(fail: boolean): void
  /** 让「助手正在做」的接口一直不返回，直到调用返回的释放函数 */
  holdRunning(): () => void
  /** 除了读取之外的请求（非 GET） */
  writes(): string[]
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' }
  })
}

export function installBackend(): FakeBackend {
  let items: readonly DecisionItemDto[] = []
  let failing = false
  let running = 0
  let runningFailing = false
  let runningGate: Promise<void> | null = null
  const calls: string[] = []
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input))
    const method = (init?.method ?? 'GET').toUpperCase()
    if (method !== 'GET') calls.push(`${method} ${url.pathname}`)
    if (url.pathname.endsWith('/decisions')) {
      if (failing)
        return json({ status: 'error', error: { code: 'E_INTERNAL', message: 'x' } }, 500)
      return json({ status: 'success', data: listData(items) })
    }
    if (url.pathname.endsWith('/matters/item-dispatches')) {
      if (runningGate) await runningGate
      if (runningFailing)
        return json({ status: 'error', error: { code: 'E_INTERNAL', message: 'x' } }, 500)
      const rows = Array.from({ length: running }, (_, i) => ({ id: i + 1 }))
      return json({ status: 'success', data: { items: rows } })
    }
    return json({ status: 'success', data: {} })
  })
  vi.stubGlobal('fetch', fetchMock)
  return {
    fetch: fetchMock,
    setDecisions: (next) => {
      items = next
    },
    failDecisions: (fail) => {
      failing = fail
    },
    setRunning: (n) => {
      running = n
    },
    failRunning: (fail) => {
      runningFailing = fail
    },
    holdRunning: () => {
      let release!: () => void
      runningGate = new Promise<void>((r) => {
        release = r
      })
      return () => {
        runningGate = null
        release()
      }
    },
    writes: () => calls
  }
}

/** createDecisionDeckStore 的包装抓到的牌堆实例，按创建顺序 */
export const captured: DecisionDeckStore[] = []
