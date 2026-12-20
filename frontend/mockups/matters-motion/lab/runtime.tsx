// 运行时接口 —— 场景作者取动效数值的唯一入口。
//
//   const m = useLabMotion()
//   <motion.div animate={{ y: 0 }} transition={m.reduced ? m.fade : m.spring('panel')} />
//
// 慢放对四种技术都生效：
//   motion/react  m.spring()/m.tween()/m.fade 返回已按速度缩放的 transition
//   GSAP          外壳把 gsap.globalTimeline.timeScale 同步为全局速度；时长写 m.gsapSec(ms)
//   CSS 动画      舞台根节点上有 --lab-speed，循环时长写 calc(var(--tok-…) / var(--lab-speed))
//   定时器编排    m.ms(ms) 换算；useLabSequence() 提供可取消的 wait()
//
// 减少动效：m.reduced 是实验台开关的结果（跟随系统时读 @shared/hooks/useReducedMotion）。
// 子树覆盖：<LabMotionScope reduced speed> 可以对一棵子树强制指定。

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import { MotionConfig, type Transition } from 'motion/react'

import { useReducedMotion as useSystemReducedMotion } from '@shared/hooks/useReducedMotion'
import { DUR, gsap } from '@shared/lib/gsap'

import { CSS_EASE, EASE_OUT_START_SLOPE, GSAP_EASE, MOTION_EASE } from './ease'
import { type KnobGroup, resolveKnobs } from './knobs'
import { useLabStore } from './store'
import { hasUserActivation } from './viewport'
import {
  type CoreTokens,
  type LabEaseName,
  type SpringTokenName,
  TOKEN_DEF_BY_NAME,
  TOKEN_DEFS,
  resolveCoreTokens
} from './tokens'

// ── 环境：速度 / 减少动效 / 可见性 ───────────────────────────────────────

interface MotionEnv {
  /** 本子树的播放速度（1 / 0.5 / 0.25 / 0.1，或 Scope 指定的任意正数） */
  speed: number
  /** 本子树是否减少动效 */
  reduced: boolean
  /** 全局速度（= GSAP globalTimeline 的 timeScale），用于 gsapSec 换算 */
  globalSpeed: number
  /** 页面是否可见（document.visibilityState） */
  visible: boolean
}

const DEFAULT_ENV: MotionEnv = { speed: 1, reduced: false, globalSpeed: 1, visible: true }
const MotionEnvContext = createContext<MotionEnv>(DEFAULT_ENV)

/** 带时长的令牌 → 取哪一个参数作为「这个令牌的时长」 */
export type TweenTokenName = 'arm' | 'morph' | 'throw' | 'reveal' | 'shimmer' | 'undo' | 'wash'

const TWEEN_MS: Record<TweenTokenName, (t: CoreTokens) => number> = {
  arm: (t) => t.arm.duration,
  morph: (t) => t.morph.duration,
  throw: (t) => t.throw.key,
  reveal: (t) => t.reveal.segment,
  shimmer: (t) => t.shimmer.period,
  undo: (t) => t.undo.duration,
  wash: (t) => t.wash.duration
}

export interface SpringOpts {
  /** 初速度（单位/秒，按真实速度给，内部会按播放速度缩放） */
  velocity?: number
  /** 延迟，毫秒（未缩放） */
  delay?: number
}

export interface TweenOpts {
  /** 缺省：令牌自己的曲线；传毫秒数时缺省 standard */
  ease?: LabEaseName
  /** 延迟，毫秒（未缩放） */
  delay?: number
}

export interface LabMotion {
  /** 令牌当前值（未缩放的原始数值：毫秒、像素、倍数） */
  readonly tokens: CoreTokens
  /** 当前子树的播放速度 */
  readonly speed: number
  /** 当前子树是否减少动效 */
  readonly reduced: boolean
  /** 页面是否可见；不可见时应暂停基于定时器的循环 */
  readonly visible: boolean

  /** motion/react 弹簧：刚度 ×s²、阻尼 ×s、质量不变（精确的时间缩放） */
  spring(name: SpringTokenName, opts?: SpringOpts): Transition
  /** motion/react 补间：时长 ÷s。传令牌名用令牌的时长和曲线，传数字则是毫秒 */
  tween(nameOrMs: TweenTokenName | number, opts?: TweenOpts): Transition
  /** 发牌：第 index 项的 layout 弹簧 + 错开延迟；超过「最多错开项数」的项直接到位 */
  deal(index: number): Transition
  /** 发牌第 index 项的延迟，毫秒（未缩放）；不做动画的项返回 null */
  dealDelay(index: number): number | null
  /** 抛出时长，毫秒（未缩放）。给了拖动速度就按速度反推并夹在 [min, max]，否则用键盘时长 */
  throwMs(distance: number, velocity?: number): number
  /** 抛出的 motion transition（EASE_OUT，已缩放） */
  throwTransition(distance: number, velocity?: number): Transition
  /** 减少动效的标准替代：120 ms 淡入淡出（已缩放，只该用在 opacity 上） */
  readonly fade: Transition
  /** 直接到终态 */
  readonly instant: Transition

  /** 定时器用：原始毫秒 → 真实等待毫秒（÷s） */
  ms(rawMs: number): number
  /** GSAP 用：原始毫秒 → 写进 gsap 的秒数（全局慢放已由 timeScale 处理，这里只补子树差） */
  gsapSec(rawMs: number): number
  /** GSAP 的 ease 名：standard / labOut / none */
  readonly gsapEase: Readonly<Record<LabEaseName, string>>
  /** motion/react 的 ease 值 */
  readonly ease: typeof MOTION_EASE
}

function sec(ms: number): number {
  return ms / 1000
}

/** 纯函数版本：给定令牌与环境，造一个 LabMotion。组件里用 useLabMotion()。 */
export function createLabMotion(tokens: CoreTokens, env: MotionEnv): LabMotion {
  const s = env.speed > 0 ? env.speed : 1
  const spring = (name: SpringTokenName, opts?: SpringOpts): Transition => {
    const v = tokens[name]
    const t: Transition = {
      type: 'spring',
      stiffness: v.stiffness * s * s,
      damping: v.damping * s,
      mass: v.mass
    }
    if (opts?.velocity !== undefined) t.velocity = opts.velocity * s
    if (opts?.delay) t.delay = sec(opts.delay) / s
    return t
  }
  const tween = (nameOrMs: TweenTokenName | number, opts?: TweenOpts): Transition => {
    const raw = typeof nameOrMs === 'number' ? nameOrMs : TWEEN_MS[nameOrMs](tokens)
    const easeName: LabEaseName =
      opts?.ease ??
      (typeof nameOrMs === 'number' ? 'standard' : (TOKEN_DEF_BY_NAME[nameOrMs].ease ?? 'standard'))
    const t: Transition = { type: 'tween', duration: sec(raw) / s, ease: MOTION_EASE[easeName] }
    if (opts?.delay) t.delay = sec(opts.delay) / s
    return t
  }
  const dealDelay = (index: number): number | null => {
    if (index >= tokens.deal.maxStagger) return null
    return Math.max(0, index) * tokens.deal.stagger
  }
  const instant: Transition = { duration: 0 }
  const throwMs = (distance: number, velocity?: number): number => {
    const { min, max, key } = tokens.throw
    const lo = Math.min(min, max)
    const hi = Math.max(min, max)
    if (velocity === undefined || Math.abs(velocity) < 1) return key
    // EASE_OUT 起始斜率 k：位移 d 用时 T 时，起始速度 = k·d/T。令它等于拖动速度 v。
    const T = (EASE_OUT_START_SLOPE * Math.abs(distance)) / Math.abs(velocity)
    return Math.min(hi, Math.max(lo, T * 1000))
  }
  return {
    tokens,
    speed: s,
    reduced: env.reduced,
    visible: env.visible,
    spring,
    tween,
    deal: (index) => {
      const d = dealDelay(index)
      return d === null ? instant : spring('layout', { delay: d })
    },
    dealDelay,
    throwMs,
    throwTransition: (distance, velocity) => tween(throwMs(distance, velocity), { ease: 'out' }),
    fade: { type: 'tween', duration: DUR.fast / s, ease: MOTION_EASE.standard },
    instant,
    ms: (raw) => raw / s,
    gsapSec: (raw) => (sec(raw) * env.globalSpeed) / s,
    gsapEase: GSAP_EASE,
    ease: MOTION_EASE
  }
}

/** 所有动效只通过它取值。返回值在令牌、速度、减少动效不变时引用稳定。 */
export function useLabMotion(): LabMotion {
  const env = useContext(MotionEnvContext)
  const values = useLabStore((st) => st.values)
  const tokens = useMemo(() => resolveCoreTokens(values), [values])
  return useMemo(() => createLabMotion(tokens, env), [tokens, env])
}

/** 场景旋钮的当前值（见 knobs.ts 的 defineKnobs）。 */
export function useKnobs<K extends string>(group: KnobGroup<K>): Record<K, number> {
  const values = useLabStore((st) => st.values)
  return useMemo(() => resolveKnobs(group, values), [group, values])
}

// ── 可见性 ──────────────────────────────────────────────────────────────

function subscribeVisibility(cb: () => void): () => void {
  document.addEventListener('visibilitychange', cb)
  return () => document.removeEventListener('visibilitychange', cb)
}

/** 页面是否可见。基于定时器的循环在不可见时应停下（CSS 循环由舞台根节点统一暂停）。 */
export function useDocumentVisible(): boolean {
  return useSyncExternalStore(
    subscribeVisibility,
    () => document.visibilityState !== 'hidden',
    () => true
  )
}

// ── 子树覆盖 ────────────────────────────────────────────────────────────

export interface LabMotionScopeProps {
  /** 强制本子树减少动效开（true）或关（false）；不传则继承 */
  reduced?: boolean
  /** 强制本子树的播放速度；不传则继承 */
  speed?: number
  children?: React.ReactNode
}

/**
 * 对一棵子树强制指定「减少动效」与速度。同时：
 * - 包一层 MotionConfig reducedMotion="never"：motion 不再自己看系统设置去掉位移，
 *   减少动效与否只由实验台开关（经 m.reduced）决定，替代表现由场景显式给出；
 * - 包一层 display: contents 的元素，带 data-lab-reduced 与 --lab-speed，
 *   让 CSS 动画也按本子树的速度走。
 * 注意：GSAP 的全局 timeScale 只有一个；子树速度靠 m.gsapSec() 换算补上。
 */
export function LabMotionScope({
  reduced,
  speed,
  children
}: LabMotionScopeProps): React.JSX.Element {
  const parent = useContext(MotionEnvContext)
  const nextReduced = reduced ?? parent.reduced
  const nextSpeed = speed !== undefined && speed > 0 ? speed : parent.speed
  const env = useMemo<MotionEnv>(
    () => ({ ...parent, reduced: nextReduced, speed: nextSpeed }),
    [parent, nextReduced, nextSpeed]
  )
  return (
    <MotionEnvContext.Provider value={env}>
      <MotionConfig reducedMotion="never">
        <div
          data-lab-scope=""
          data-lab-reduced={env.reduced ? 'true' : 'false'}
          style={{ display: 'contents', ['--lab-speed' as string]: String(env.speed) }}
        >
          {children}
        </div>
      </MotionConfig>
    </MotionEnvContext.Provider>
  )
}

// ── 定时器编排 ──────────────────────────────────────────────────────────

class SequenceCancelled extends Error {
  constructor() {
    super('sequence cancelled')
  }
}

export interface SequenceApi {
  /** 等待 rawMs（按速度缩放）。序列被取消时，这里抛出的取消信号由 run() 内部吞掉。 */
  wait(rawMs: number): Promise<void>
  /** 序列是否已被取消（同步代码里自查用） */
  readonly signal: AbortSignal
}

export interface LabSequence {
  /** 开始一段编排；会先取消上一段。组件卸载时自动取消。 */
  run(script: (api: SequenceApi) => Promise<void> | void): void
  /** 取消当前编排和所有 after() 定时器 */
  cancel(): void
  /** rawMs 后执行一次（按速度缩放）。返回取消函数。组件卸载时自动清理。 */
  after(rawMs: number, fn: () => void): () => void
}

/**
 * 基于定时器的编排。等待时长在调用 wait() 的那一刻按当时的速度换算。
 *
 *   const seq = useLabSequence()
 *   useEffect(() => seq.run(async ({ wait }) => {
 *     setStage('running'); await wait(600)
 *     setStage('done')
 *   }), [playKey])
 */
export function useLabSequence(): LabSequence {
  const m = useLabMotion()
  const msRef = useRef(m.ms)
  msRef.current = m.ms
  const controller = useRef<AbortController | null>(null)
  const timers = useRef(new Set<number>())

  const cancel = useCallback((): void => {
    controller.current?.abort()
    controller.current = null
    for (const id of timers.current) window.clearTimeout(id)
    timers.current.clear()
  }, [])

  const after = useCallback((rawMs: number, fn: () => void): (() => void) => {
    const id = window.setTimeout(() => {
      timers.current.delete(id)
      fn()
    }, msRef.current(rawMs))
    timers.current.add(id)
    return () => {
      window.clearTimeout(id)
      timers.current.delete(id)
    }
  }, [])

  const run = useCallback((script: (api: SequenceApi) => Promise<void> | void): void => {
    controller.current?.abort()
    const ac = new AbortController()
    controller.current = ac
    const wait = (rawMs: number): Promise<void> =>
      new Promise<void>((resolve, reject) => {
        if (ac.signal.aborted) {
          reject(new SequenceCancelled())
          return
        }
        const id = window.setTimeout(() => {
          ac.signal.removeEventListener('abort', onAbort)
          resolve()
        }, msRef.current(rawMs))
        const onAbort = (): void => {
          window.clearTimeout(id)
          reject(new SequenceCancelled())
        }
        ac.signal.addEventListener('abort', onAbort, { once: true })
      })
    Promise.resolve()
      .then(() => script({ wait, signal: ac.signal }))
      .catch((err: unknown) => {
        if (err instanceof SequenceCancelled) return
        throw err
      })
  }, [])

  useEffect(() => cancel, [cancel])

  return useMemo(() => ({ run, cancel, after }), [run, cancel, after])
}

// ── 重播 ────────────────────────────────────────────────────────────────

interface ReplayRegistry {
  register(fn: () => void): () => void
}

export const ReplayRegistryContext = createContext<ReplayRegistry | null>(null)

/**
 * 接管外壳的「重播」按钮。注册了回调的场景，点重播时调用回调；
 * 没有注册的场景，外壳换 key 整个重挂。
 */
export function useReplay(fn: () => void): void {
  const registry = useContext(ReplayRegistryContext)
  const ref = useRef(fn)
  ref.current = fn
  useEffect(() => {
    if (!registry) return
    return registry.register(() => ref.current())
  }, [registry])
}

// ── 舞台键盘 ────────────────────────────────────────────────────────────

export const StageElementContext = createContext<HTMLElement | null>(null)

function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false
  if (target.isContentEditable) return true
  const tag = target.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT'
}

/**
 * 监听舞台上的按键（舞台获得焦点或焦点在舞台内时）。正在输入框里打字时不触发。
 * 托管页面在 iframe 里，只有 iframe 获得焦点后才收得到键盘：外壳在切换场景和点击
 * 舞台时会把焦点放到舞台上，场景只需在界面上给出按键提示。
 */
export function useStageKeydown(handler: (e: KeyboardEvent) => void): void {
  const stage = useContext(StageElementContext)
  const ref = useRef(handler)
  ref.current = handler
  useEffect(() => {
    if (!stage) return
    const onKey = (e: KeyboardEvent): void => {
      if (isTypingTarget(e.target)) return
      if (e.metaKey || e.ctrlKey || e.altKey) return
      ref.current(e)
    }
    stage.addEventListener('keydown', onKey)
    return () => stage.removeEventListener('keydown', onKey)
  }, [stage])
}

/** 舞台元素的 ref。共享组件的键盘只在焦点位于这个元素内时响应（例如牌堆的 keyboardRoot）。 */
export function useStageRef(): React.RefObject<HTMLElement | null> {
  const stage = useContext(StageElementContext)
  return useMemo(() => ({ current: stage }), [stage])
}

/** 把焦点放回舞台（例如场景里点了按钮之后想继续收键盘）。 */
export function useFocusStage(): () => void {
  const stage = useContext(StageElementContext)
  return useCallback(() => {
    // 场景可能在挂载或自动演示时调用：没有用户激活就不聚焦（iframe 里会触发权限策略报错）
    if (!hasUserActivation()) return
    stage?.focus({ preventScroll: true })
  }, [stage])
}

// ── 舞台根节点（只给外壳用） ────────────────────────────────────────────

function kebab(s: string): string {
  return s.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)
}

/** 舞台根节点上的 CSS 变量：--tok-<令牌>-<参数>（带单位）、--lab-speed、--lab-ease-*。 */
export function stageCssVars(tokens: CoreTokens, speed: number): Record<string, string> {
  const vars: Record<string, string> = { '--lab-speed': String(speed) }
  for (const def of TOKEN_DEFS) {
    const group = tokens[def.name] as unknown as Record<string, number>
    for (const p of def.params) {
      const v = group[p.key]
      const unit = p.unit === 'ms' ? 'ms' : p.unit === 'px' ? 'px' : ''
      vars[`--tok-${def.name}-${kebab(p.key)}`] = `${v}${unit}`
    }
  }
  for (const [name, css] of Object.entries(CSS_EASE)) vars[`--lab-ease-${name}`] = css
  return vars
}

export interface LabStageRootProps {
  className?: string
  children?: React.ReactNode
  onElement?: (el: HTMLDivElement | null) => void
}

/** 读实验台开关，向下提供环境，并把全局速度同步给 GSAP。 */
export function LabStageRoot({
  className,
  children,
  onElement
}: LabStageRootProps): React.JSX.Element {
  const mode = useLabStore((st) => st.ui.reducedMode)
  const speed = useLabStore((st) => st.ui.speed)
  const values = useLabStore((st) => st.values)
  const system = useSystemReducedMotion()
  const visible = useDocumentVisible()
  const reduced = mode === 'on' ? true : mode === 'off' ? false : system
  const [el, setEl] = useState<HTMLDivElement | null>(null)
  const onElementRef = useRef(onElement)
  onElementRef.current = onElement
  const setRef = useCallback((node: HTMLDivElement | null) => {
    setEl(node)
    onElementRef.current?.(node)
  }, [])

  useEffect(() => {
    gsap.globalTimeline.timeScale(speed)
  }, [speed])

  const env = useMemo<MotionEnv>(
    () => ({ speed, reduced, globalSpeed: speed, visible }),
    [speed, reduced, visible]
  )
  const tokens = useMemo(() => resolveCoreTokens(values), [values])
  const style = useMemo(() => stageCssVars(tokens, speed), [tokens, speed])

  return (
    <MotionEnvContext.Provider value={env}>
      <MotionConfig reducedMotion="never">
        <StageElementContext.Provider value={el}>
          <div
            ref={setRef}
            tabIndex={-1}
            data-lab-stage=""
            data-lab-reduced={reduced ? 'true' : 'false'}
            data-lab-paused={visible ? 'false' : 'true'}
            className={className}
            style={style as React.CSSProperties}
          >
            {children}
          </div>
        </StageElementContext.Provider>
      </MotionConfig>
    </MotionEnvContext.Provider>
  )
}
