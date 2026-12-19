// 一行两边同时触发：行上的按钮 fire() 一次，两边各自订阅的处理函数都跑一遍。
// 两边是同一个组件在不同的 LabMotionScope 里各渲染一份，各自持有自己的状态，
// 只共用这条信号线，所以「同一个按钮驱动两边」不需要把状态提到行上。

import { useEffect, useRef, useSyncExternalStore } from 'react'

export interface Bus {
  /** 触发一次 */
  fire(): void
  /** 已触发次数（给 playKey 用） */
  count(): number
  subscribe(fn: () => void): () => void
}

export function createBus(): Bus {
  let n = 0
  const listeners = new Set<() => void>()
  return {
    fire() {
      n += 1
      for (const fn of [...listeners]) fn()
    },
    count: () => n,
    subscribe(fn) {
      listeners.add(fn)
      return () => listeners.delete(fn)
    }
  }
}

/** 每次触发时调用 handler（挂载时不调用）。handler 不需要稳定引用 */
export function useBusEffect(bus: Bus, handler: (n: number) => void): void {
  const ref = useRef(handler)
  ref.current = handler
  useEffect(() => bus.subscribe(() => ref.current(bus.count())), [bus])
}

/** 订阅触发次数：组件跟着重渲染，playKey 一类的东西直接用 */
export function useBusCount(bus: Bus): number {
  return useSyncExternalStore(bus.subscribe, bus.count, bus.count)
}
