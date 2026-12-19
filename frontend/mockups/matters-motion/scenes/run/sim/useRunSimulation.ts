// 模拟运行的 React 封装：引擎的速度、窗口可见性从实验台同步，状态用 useSyncExternalStore 订阅。
//
//   const sim = useRunSimulation(runVariant('ask'), {
//     onNeedsMe: (e) => openDeck(e.decisionId),
//     onDone: (e) => toast(e.summary)
//   })
//   sim.start(); sim.pause(); sim.answer()          // 外部驱动
//   const off = sim.on('stalled', (e) => …)         // 任意时刻订阅事件
//
// 变体换了会自动重置（回到未开始）。「今天」工作台想同时跑多条，每条各调一次这个 hook。

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'

import { useLabMotion } from '../../../lab'
import {
  DEFAULT_FOCUS_DWELL,
  MIN_TOOL_MS,
  RunEngine,
  type RunSimEvent,
  type RunSimEventOf,
  type RunSimEventType,
  type RunSnapshot
} from './engine'
import type { RunVariant } from './variants'

export interface RunSimulationOptions {
  /** 挂载后自动开始，缺省 false */
  autoStart?: boolean
  /** 流光焦点最短停留（1× 毫秒），缺省 900 */
  focusDwell?: number
  /** 工具行最短显示（1× 毫秒），缺省 400 */
  minToolMs?: number
  /** 停在一张决策卡上，需要我 */
  onNeedsMe?: (e: RunSimEventOf<'needs-me'>) => void
  /** 全部完成 */
  onDone?: (e: RunSimEventOf<'done'>) => void
  /** 一步卡住（超时没有进展） */
  onStalled?: (e: RunSimEventOf<'stalled'>) => void
  /** 受阻或失败，不会自己继续 */
  onBlocked?: (e: RunSimEventOf<'blocked' | 'failed'>) => void
  /** 所有事件 */
  onEvent?: (e: RunSimEvent) => void
}

export interface RunSimulation {
  /** 当前快照（不可变；状态变化时才换新对象） */
  snapshot: RunSnapshot
  /** 开始；已暂停则继续 */
  start(): void
  pause(): void
  resume(): void
  /** 开始 / 暂停 / 继续三合一 */
  toggle(): void
  /** 回到未开始，可以同时换变体 */
  reset(variant?: RunVariant): void
  /** 重新开始：reset 再 start */
  restart(): void
  /** 告知「已回答」，运行接着往下走 */
  answer(): void
  /** 订阅事件，返回取消函数 */
  on<T extends RunSimEventType>(type: T, fn: (e: RunSimEventOf<T>) => void): () => void
  /** 当前时钟（1× 毫秒），不触发渲染 */
  now(): number
  /** 底层引擎：需要框架无关的用法时用 */
  engine: RunEngine
}

export function useRunSimulation(
  variant: RunVariant,
  options: RunSimulationOptions = {}
): RunSimulation {
  const m = useLabMotion()
  const [engine] = useState(
    () =>
      new RunEngine(variant, {
        focusDwell: options.focusDwell ?? DEFAULT_FOCUS_DWELL,
        minToolMs: options.minToolMs ?? MIN_TOOL_MS
      })
  )

  // 速度和可见性每次渲染同步（赋值而已，不触发订阅）
  engine.configure({
    speed: m.speed,
    visible: m.visible,
    focusDwell: options.focusDwell ?? DEFAULT_FOCUS_DWELL,
    minToolMs: options.minToolMs ?? MIN_TOOL_MS
  })

  const snapshot = useSyncExternalStore(engine.subscribe, engine.getSnapshot, engine.getSnapshot)

  // 组件挂载 / 卸载：StrictMode 下会走两遍，attach / detach 对称
  useEffect(() => {
    engine.attach()
    return () => engine.detach()
  }, [engine])

  // 换变体 → 重置
  useEffect(() => {
    if (engine.getSnapshot().variant.id !== variant.id) engine.reset(variant)
  }, [engine, variant])

  // 回调放 ref，订阅只做一次
  const optsRef = useRef(options)
  optsRef.current = options
  useEffect(
    () =>
      engine.onAny((e) => {
        const o = optsRef.current
        o.onEvent?.(e)
        if (e.type === 'needs-me') o.onNeedsMe?.(e)
        else if (e.type === 'done') o.onDone?.(e)
        else if (e.type === 'stalled') o.onStalled?.(e)
        else if (e.type === 'blocked' || e.type === 'failed') o.onBlocked?.(e)
      }),
    [engine]
  )

  const autoStarted = useRef(false)
  useEffect(() => {
    if (options.autoStart && !autoStarted.current) {
      autoStarted.current = true
      engine.start()
    }
  }, [engine, options.autoStart])

  const start = useCallback(() => engine.start(), [engine])
  const pause = useCallback(() => engine.pause(), [engine])
  const resume = useCallback(() => engine.resume(), [engine])
  const toggle = useCallback(() => engine.toggle(), [engine])
  const reset = useCallback((v?: RunVariant) => engine.reset(v), [engine])
  const restart = useCallback(() => {
    engine.reset()
    engine.start()
  }, [engine])
  const answer = useCallback(() => engine.answer(), [engine])
  const on = useCallback<RunSimulation['on']>((type, fn) => engine.on(type, fn), [engine])
  const now = useCallback(() => engine.now(), [engine])

  return useMemo(
    () => ({ snapshot, start, pause, resume, toggle, reset, restart, answer, on, now, engine }),
    [snapshot, start, pause, resume, toggle, reset, restart, answer, on, now, engine]
  )
}
