// 错开规则（spec §8.7）：列表里多项同时变化时，按 deal.stagger（默认 40 ms）错开，
// 最多错开 deal.maxStagger（默认 5）项；第 6 项起不再各自错开，和第 5 项同一时刻到位，
// 所以 20 项和 8 项的总时长一样，不拖尾。
// 减少动效：全部同时到位，只做 120 ms 淡入，不位移。
//
//   const stagger = useStagger()
//   items.map((it, i) => <motion.li key={it.id} {...stagger.enterProps(i)} />)
//
//   <StaggerItem index={i}>…</StaggerItem>            // 现成的进入动画
//   const shown = useStaggeredValue(value, i)          // 值按错开时间落到界面上（更新用）

import { useEffect, useRef, useState } from 'react'
import { motion, type HTMLMotionProps, type Transition } from 'motion/react'

import { useLabMotion } from '../../lab'

export interface EnterProps {
  initial: { opacity: number; y: number }
  animate: { opacity: number; y: number }
  transition: Transition
}

export interface StaggerApi {
  /** 相邻两项的间隔，毫秒（1× 速度下的值） */
  readonly step: number
  /** 最多错开几项 */
  readonly max: number
  /** 第 index 项（从 0 数）是否有自己的错开延迟；减少动效时恒为 false */
  staggered(index: number): boolean
  /** 第 index 项的延迟，毫秒（1× 速度下）。第 max 项起与第 max - 1 项相同；减少动效时为 0 */
  delay(index: number): number
  /** 第 index 项的 transition：layout 弹簧加上面的延迟；减少动效时是 120 ms 淡入 */
  transition(index: number): Transition
  /** 进入动画的 props，直接展开到 motion 元素上。rise 是起始的下移像素，缺省 8 */
  enterProps(index: number, rise?: number): EnterProps
}

export function useStagger(): StaggerApi {
  const m = useLabMotion()
  const { stagger, maxStagger } = m.tokens.deal
  const max = Math.max(1, Math.round(maxStagger))
  const reduced = m.reduced
  const delay = (index: number): number =>
    reduced ? 0 : Math.min(Math.max(index, 0), max - 1) * stagger
  const transition = (index: number): Transition =>
    reduced ? m.fade : m.spring('layout', { delay: delay(index) })
  return {
    step: stagger,
    max,
    staggered: (index) => !reduced && index >= 0 && index < max,
    delay,
    transition,
    enterProps: (index, rise = 8) => ({
      initial: { opacity: 0, y: reduced ? 0 : rise },
      animate: { opacity: 1, y: 0 },
      transition: transition(index)
    })
  }
}

export interface StaggerItemProps extends Omit<HTMLMotionProps<'div'>, 'initial' | 'animate'> {
  /** 在这一批里是第几项（从 0 数） */
  index: number
  /** 为 false 时不做进入动画（已经在列表里的项）。缺省 true */
  enter?: boolean
  /** 起始下移像素，缺省 8 */
  rise?: number
}

/** 带错开进入动画的列表项。整批重播就给父级换 key。 */
export function StaggerItem({
  index,
  enter = true,
  rise,
  children,
  ...rest
}: StaggerItemProps): React.JSX.Element {
  const stagger = useStagger()
  const p = stagger.enterProps(index, rise)
  return (
    <motion.div
      {...rest}
      initial={enter ? p.initial : false}
      animate={p.animate}
      transition={p.transition}
      data-stagger-index={index}
      data-stagger-delay={stagger.delay(index)}
    >
      {children}
    </motion.div>
  )
}

// 同一批、同一延迟的更新共用一个定时器、在同一个任务里落下：第 5 项和之后的项因此严格同一帧到位，
// 不会因为各自的定时器先后触发而差上一两帧。
interface TimerGroup {
  fns: Set<() => void>
  timer: number
}
const groups = new Map<string, TimerGroup>()
let epoch = 0
let epochQueued = false
function currentEpoch(): number {
  if (!epochQueued) {
    epochQueued = true
    queueMicrotask(() => {
      epoch += 1
      epochQueued = false
    })
  }
  return epoch
}

function scheduleGrouped(delayMs: number, realMs: number, fn: () => void): () => void {
  const key = `${currentEpoch()}:${delayMs}:${realMs}`
  let g = groups.get(key)
  if (!g) {
    const created: TimerGroup = { fns: new Set(), timer: 0 }
    created.timer = window.setTimeout(() => {
      groups.delete(key)
      created.fns.forEach((f) => f())
    }, realMs)
    groups.set(key, created)
    g = created
  }
  g.fns.add(fn)
  const group = g
  return () => {
    group.fns.delete(fn)
    if (group.fns.size === 0 && groups.get(key) === group) {
      window.clearTimeout(group.timer)
      groups.delete(key)
    }
  }
}

/**
 * 「更新」用：返回要显示的值。value 变了以后，第 index 项等自己的错开时间再换上，
 * 之前一直显示旧值，所以前几项依次换、第 6 项起和第 5 项同一帧换。减少动效时立即换。
 */
export function useStaggeredValue<T>(value: T, index: number): T {
  const stagger = useStagger()
  const m = useLabMotion()
  const [shown, setShown] = useState<T>(value)
  const delayRef = useRef({ delay: 0, real: 0 })
  const d = stagger.delay(index)
  delayRef.current = { delay: d, real: m.ms(d) }
  useEffect(() => {
    const { delay, real } = delayRef.current
    if (delay <= 0) {
      setShown(value)
      return
    }
    return scheduleGrouped(delay, real, () => setShown(value))
  }, [value])
  return shown
}
