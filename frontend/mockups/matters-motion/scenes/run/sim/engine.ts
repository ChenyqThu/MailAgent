// 模拟运行引擎：按 fixtures 里的运行脚本回放，时间走实验台的速度。
//
// - 虚拟时钟：每帧 clock += 真实帧间隔 × 速度。改速度、暂停、窗口不可见，都只是时钟少走或不走，
//   不需要重排定时器。脚本里的 at 是 1× 毫秒，clock 也是 1× 毫秒。
// - 纯 TypeScript，不依赖 React：「今天」工作台可以直接 new 一个或多个，再用 useSyncExternalStore 订阅。
//   React 侧的薄封装见 useRunSimulation.ts。
// - 每个工具调用至少显示 minToolMs：脚本里跑得更快的 tool-end 会被推迟到「开始 + 400 ms」。
// - 流光焦点：最近有输出的进行中步骤；并行时为避免来回跳，焦点至少停留 focusDwell 才换，
//   焦点那一步结束或停下时立即换。

import {
  answerRun,
  initialRunState,
  reduceRun,
  shiftEvents,
  type RunEvent,
  type RunOutput,
  type RunState,
  type RunStepState
} from '../../../fixtures'
import type { RunVariant } from './variants'

/** 每个工具调用至少显示的时长（spec §8.5），1× 毫秒 */
export const MIN_TOOL_MS = 400
/** 流光焦点的默认最短停留，1× 毫秒 */
export const DEFAULT_FOCUS_DWELL = 900
const HOLD_MARGIN_MS = 24

export type RunPhase =
  | 'idle' // 还没开始
  | 'running' // 有步骤在跑
  | 'needs-me' // 停在一张决策卡上
  | 'stalled' // 有一步超时没有进展
  | 'blocked' // 受阻，不会自己继续
  | 'failed' // 失败，不会自己继续
  | 'done' // 全部完成

export interface RunSnapshot {
  variant: RunVariant
  /** 事件折叠后的状态（fixtures 的 reduceRun） */
  run: RunState
  phase: RunPhase
  /** 已开始（含已结束） */
  started: boolean
  /** 暂停中：时钟不走 */
  paused: boolean
  /** 携带流光的步骤 id；没有进行中的步骤时为 null */
  focusId: string | null
  /** 焦点步骤是第几步（0 起），没有为 -1 */
  focusIndex: number
  /** 最近一次状态变化时的时钟（1× 毫秒） */
  elapsed: number
  /** 每次重置加一：视图用它丢掉自己的局部状态 */
  epoch: number
}

export type RunSimEvent =
  | { type: 'started' }
  | { type: 'paused' }
  | { type: 'resumed' }
  | { type: 'reset' }
  | { type: 'step-started'; stepId: string }
  | { type: 'step-done'; stepId: string }
  | { type: 'needs-me'; stepId: string; decisionId: string }
  | { type: 'answered'; stepId: string | null; decisionId: string | null }
  | { type: 'stalled'; stepId: string; note: string }
  | { type: 'blocked'; stepId: string; reason: string }
  | { type: 'failed'; stepId: string; reason: string }
  | { type: 'done'; summary: string; outputs: RunOutput[]; elapsed: number }

export type RunSimEventType = RunSimEvent['type']
export type RunSimEventOf<T extends RunSimEventType> = Extract<RunSimEvent, { type: T }>

export interface RunEngineOptions {
  /** 工具行最短显示时长，缺省 400 */
  minToolMs?: number
  /** 流光焦点最短停留，缺省 900 */
  focusDwell?: number
}

/** 把过快的 tool-end 推迟到「开始 + minMs」，并按时间稳定排序。 */
export function normalizeEvents(events: readonly RunEvent[], minMs: number): RunEvent[] {
  const startAt = new Map<string, number>()
  const out = events.map((e, i) => {
    if (e.type === 'tool-start') startAt.set(e.call, e.at)
    if (e.type === 'tool-end') {
      const s = startAt.get(e.call)
      if (s !== undefined && e.at < s + minMs) return { e: { ...e, at: s + minMs }, i }
    }
    return { e, i }
  })
  out.sort((a, b) => a.e.at - b.e.at || a.i - b.i)
  return out.map((x) => x.e)
}

function derivePhase(started: boolean, run: RunState, variant: RunVariant): RunPhase {
  if (!started) return 'idle'
  if (run.done) return 'done'
  if (run.blocked) return variant.failure === 'error' ? 'failed' : 'blocked'
  if (run.needsMe) return 'needs-me'
  if (run.steps.some((s) => s.status === 'stalled')) return 'stalled'
  return 'running'
}

/** 最近有输出的进行中步骤；时间相同取靠前的 */
function latestRunning(run: RunState): RunStepState | null {
  let best: RunStepState | null = null
  for (const s of run.steps) {
    if (s.status !== 'running') continue
    if (!best || s.lastActivity > best.lastActivity) best = s
  }
  return best
}

const TERMINAL: readonly RunPhase[] = ['done', 'blocked', 'failed', 'needs-me']

export class RunEngine {
  private snap: RunSnapshot
  private readonly listeners = new Set<() => void>()
  private readonly eventListeners = new Set<(e: RunSimEvent) => void>()
  private queue: RunEvent[] = []
  private cursor = 0
  private clock = 0
  private raf: number | null = null
  private last = 0
  private speed = 1
  private visible = true
  private attached = true
  private focusSince = 0
  /** 工具调用的开始被界面采纳的时钟：tool-end 按它算「至少显示 minToolMs」，帧抖动也不会缩短 */
  private readonly toolShown = new Map<string, number>()
  private minToolMs: number
  private focusDwell: number

  constructor(variant: RunVariant, options: RunEngineOptions = {}) {
    this.minToolMs = options.minToolMs ?? MIN_TOOL_MS
    this.focusDwell = options.focusDwell ?? DEFAULT_FOCUS_DWELL
    this.snap = this.fresh(variant, 0)
  }

  // ── 订阅 ──────────────────────────────────────────────────────────────

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }

  getSnapshot = (): RunSnapshot => this.snap

  /** 订阅模拟事件（需要我、完成、卡住……）。返回取消函数。 */
  on<T extends RunSimEventType>(type: T, fn: (e: RunSimEventOf<T>) => void): () => void {
    const wrapped = (e: RunSimEvent): void => {
      if (e.type === type) fn(e as RunSimEventOf<T>)
    }
    this.eventListeners.add(wrapped)
    return () => this.eventListeners.delete(wrapped)
  }

  /** 订阅全部模拟事件 */
  onAny(fn: (e: RunSimEvent) => void): () => void {
    this.eventListeners.add(fn)
    return () => this.eventListeners.delete(fn)
  }

  // ── 配置：速度和可见性由外面（实验台）同步进来 ─────────────────────────

  configure(cfg: { speed?: number; visible?: boolean; focusDwell?: number; minToolMs?: number }): void {
    if (cfg.speed !== undefined && cfg.speed > 0) this.speed = cfg.speed
    if (cfg.visible !== undefined) this.visible = cfg.visible
    if (cfg.focusDwell !== undefined) this.focusDwell = cfg.focusDwell
    if (cfg.minToolMs !== undefined) this.minToolMs = cfg.minToolMs
  }

  /** 组件挂载时调用：恢复被 detach 停掉的循环（StrictMode 下挂载会走两遍） */
  attach(): void {
    this.attached = true
    this.ensureLoop()
  }

  /** 组件卸载时调用：停掉 rAF，状态保留 */
  detach(): void {
    this.attached = false
    this.stopLoop()
  }

  // ── 控制 ──────────────────────────────────────────────────────────────

  /** 开始。已暂停则继续；已结束需要先 reset()。 */
  start(): void {
    if (!this.snap.started) {
      this.clock = 0
      this.cursor = 0
      this.queue = normalizeEvents(this.snap.variant.script.events, this.minToolMs)
      this.toolShown.clear()
      this.focusSince = 0
      this.set({ started: true, paused: false, phase: 'running' })
      this.emit({ type: 'started' })
      this.advance()
      this.ensureLoop()
      return
    }
    if (this.snap.paused) this.resume()
  }

  pause(): void {
    if (!this.snap.started || this.snap.paused || TERMINAL.includes(this.snap.phase)) return
    this.set({ paused: true })
    this.stopLoop()
    this.emit({ type: 'paused' })
  }

  resume(): void {
    if (!this.snap.paused) return
    this.set({ paused: false })
    this.emit({ type: 'resumed' })
    this.ensureLoop()
  }

  /** 开始、暂停、继续三合一（场景的主按钮） */
  toggle(): void {
    if (!this.snap.started) this.start()
    else if (this.snap.paused) this.resume()
    else this.pause()
  }

  /** 回到未开始。可以同时换变体。 */
  reset(variant?: RunVariant): void {
    this.stopLoop()
    this.clock = 0
    this.cursor = 0
    this.queue = []
    this.toolShown.clear()
    this.focusSince = 0
    this.snap = this.fresh(variant ?? this.snap.variant, this.snap.epoch + 1)
    this.notify()
    this.emit({ type: 'reset' })
  }

  /** 告知「已回答」：清掉「需要我」，接着播脚本的 resume 部分。 */
  answer(): void {
    const { run, started } = this.snap
    if (!started || !run.needsMe) return
    const step = run.steps.find((s) => s.status === 'needs-me') ?? null
    const decisionId = run.needsMe
    this.snap = { ...this.snap, run: answerRun(run) }
    const resume = this.snap.variant.script.resume ?? []
    this.queue = normalizeEvents(shiftEvents(resume, this.clock), this.minToolMs)
    this.cursor = 0
    this.updateFocus()
    this.set({ phase: derivePhase(true, this.snap.run, this.snap.variant) })
    this.emit({ type: 'answered', stepId: step?.id ?? null, decisionId })
    this.ensureLoop()
  }

  /** 当前时钟（1× 毫秒）。不触发渲染，想读就读。 */
  now(): number {
    return this.clock
  }

  // ── 内部 ──────────────────────────────────────────────────────────────

  private fresh(variant: RunVariant, epoch: number): RunSnapshot {
    return {
      variant,
      run: initialRunState(variant.script),
      phase: 'idle',
      started: false,
      paused: false,
      focusId: null,
      focusIndex: -1,
      elapsed: 0,
      epoch
    }
  }

  private set(patch: Partial<RunSnapshot>): void {
    this.snap = { ...this.snap, ...patch, elapsed: this.clock }
    this.notify()
  }

  private notify(): void {
    for (const fn of this.listeners) fn()
  }

  private emit(e: RunSimEvent): void {
    for (const fn of this.eventListeners) fn(e)
  }

  private needsLoop(): boolean {
    const s = this.snap
    if (!s.started || s.paused || !this.attached) return false
    if (s.phase === 'done' || s.phase === 'blocked' || s.phase === 'failed') return false
    if (s.phase === 'needs-me') return this.cursor < this.queue.length
    return true
  }

  private ensureLoop(): void {
    if (this.raf !== null || !this.needsLoop() || typeof requestAnimationFrame === 'undefined') return
    this.last = performance.now()
    this.raf = requestAnimationFrame(this.frame)
  }

  private stopLoop(): void {
    if (this.raf !== null && typeof cancelAnimationFrame !== 'undefined') cancelAnimationFrame(this.raf)
    this.raf = null
  }

  private frame = (now: number): void => {
    this.raf = null
    // 单帧最多推进 250 ms 真实时间：切走标签页再回来不会一下子跳过去
    const dt = Math.min(Math.max(now - this.last, 0), 250)
    this.last = now
    if (this.visible && !this.snap.paused) {
      this.clock += dt * this.speed
      this.advance()
    }
    // 接着排下一帧，不能走 ensureLoop()：它会把 last 重置成「现在」，丢掉本帧里花掉的时间，时钟就会偏慢
    if (this.needsLoop() && this.raf === null) this.raf = requestAnimationFrame(this.frame)
  }

  /** 把时钟之前的事件全部折进状态，并按需更新焦点、发事件 */
  private advance(): void {
    const before = this.snap
    let run = before.run
    const fired: RunSimEvent[] = []
    let changed = false
    while (this.cursor < this.queue.length && this.queue[this.cursor]!.at <= this.clock) {
      const ev = this.queue[this.cursor++]!
      if (ev.type === 'tool-start') this.toolShown.set(ev.call, this.clock)
      if (ev.type === 'tool-end') {
        const shown = this.toolShown.get(ev.call)
        // 多留一帧半的余量：界面从收到事件到画出来有一帧左右的延迟，不加的话实测会差几毫秒
        const hold = this.minToolMs > 0 ? this.minToolMs + HOLD_MARGIN_MS : 0
        if (shown !== undefined && this.clock - shown < hold) {
          this.defer({ ...ev, at: shown + hold })
          continue
        }
      }
      const prev = run
      run = reduceRun(run, ev)
      changed = true
      switch (ev.type) {
        case 'step-start':
          fired.push({ type: 'step-started', stepId: ev.step })
          break
        case 'step-done':
          fired.push({ type: 'step-done', stepId: ev.step })
          break
        case 'step-needs-me':
          fired.push({ type: 'needs-me', stepId: ev.step, decisionId: ev.decisionId })
          break
        case 'step-stalled':
          fired.push({ type: 'stalled', stepId: ev.step, note: ev.note })
          break
        case 'step-blocked':
          fired.push(
            this.snap.variant.failure === 'error'
              ? { type: 'failed', stepId: ev.step, reason: ev.reason }
              : { type: 'blocked', stepId: ev.step, reason: ev.reason }
          )
          break
        case 'run-done':
          fired.push({ type: 'done', summary: ev.summary, outputs: prev.outputs, elapsed: ev.at })
          break
        default:
          break
      }
    }
    if (changed) this.snap = { ...this.snap, run }
    const focusChanged = this.updateFocus()
    if (changed || focusChanged) {
      this.set({ phase: derivePhase(true, this.snap.run, this.snap.variant) })
    }
    for (const e of fired) this.emit(e)
  }

  /** 把事件按时间插回队列里尚未处理的部分 */
  private defer(ev: RunEvent): void {
    let i = this.cursor
    while (i < this.queue.length && this.queue[i]!.at <= ev.at) i++
    this.queue.splice(i, 0, ev)
  }

  /** 更新流光焦点，返回是否变了 */
  private updateFocus(): boolean {
    const { run, focusId } = this.snap
    const cand = latestRunning(run)
    const cur = focusId ? run.steps.find((s) => s.id === focusId) : undefined
    const curValid = cur?.status === 'running'
    let next = focusId
    if (!cand) next = null
    else if (!curValid) next = cand.id
    else if (cand.id !== cur.id && this.clock - this.focusSince >= this.focusDwell) next = cand.id
    if (next === focusId) return false
    this.focusSince = this.clock
    this.snap = {
      ...this.snap,
      focusId: next,
      focusIndex: next ? run.steps.findIndex((s) => s.id === next) : -1
    }
    return true
  }
}
