// 步骤状态图标（spec §8.5）：空心圆 = 未开始，转动的环 = 进行中，勾 = 完成，
// 强调色圆点 = 等我，方块 = 已停止。图标之间用 morph 令牌变形；减少动效时直接切换、环不转。
//
// 本阶段放在图鉴里做范例；run 场景需要时可以挪到 parts/。

import { motion } from 'motion/react'

import { useLabMotion } from '../../../lab'

export type StepIconState = 'todo' | 'running' | 'done' | 'waiting' | 'stopped'

export function StepIcon({
  state,
  size = 16
}: {
  state: StepIconState
  size?: number
}): React.JSX.Element {
  const m = useLabMotion()
  const t = m.reduced ? m.instant : m.tween('morph')
  const show = (on: boolean): { opacity: number; scale: number } => ({
    opacity: on ? 1 : 0,
    scale: on ? 1 : 0.55
  })

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      aria-hidden
      className="shrink-0 overflow-visible"
    >
      {/* 空心圆 */}
      <motion.circle
        cx={10}
        cy={10}
        r={7.25}
        fill="none"
        stroke="rgb(var(--ink-fg-3))"
        strokeWidth={1.5}
        initial={false}
        animate={show(state === 'todo')}
        transition={t}
      />
      {/* 转动的环：淡底环 + 转动的弧 */}
      <motion.g initial={false} animate={show(state === 'running')} transition={t}>
        <circle
          cx={10}
          cy={10}
          r={7.25}
          fill="none"
          stroke="rgb(var(--c-accent) / 0.2)"
          strokeWidth={1.75}
        />
        <circle
          className={state === 'running' && !m.reduced ? 'tk-spin' : undefined}
          cx={10}
          cy={10}
          r={7.25}
          fill="none"
          stroke="rgb(var(--c-accent))"
          strokeWidth={1.75}
          strokeLinecap="round"
          strokeDasharray="13 46"
        />
      </motion.g>
      {/* 勾 */}
      <motion.g initial={false} animate={show(state === 'done')} transition={t}>
        <circle cx={10} cy={10} r={8} fill="rgb(var(--c-ok))" />
        <motion.path
          d="M6.3 10.3 L8.8 12.7 L13.8 7.6"
          fill="none"
          stroke="rgb(var(--ink-0))"
          strokeWidth={1.8}
          strokeLinecap="round"
          strokeLinejoin="round"
          initial={false}
          animate={{ pathLength: state === 'done' ? 1 : 0 }}
          transition={t}
        />
      </motion.g>
      {/* 等我：强调色圆点 */}
      <motion.circle
        cx={10}
        cy={10}
        r={4.5}
        fill="rgb(var(--c-accent))"
        initial={false}
        animate={show(state === 'waiting')}
        transition={t}
      />
      {/* 已停止：方块 */}
      <motion.rect
        x={6}
        y={6}
        width={8}
        height={8}
        rx={1.5}
        fill="rgb(var(--ink-fg-3))"
        initial={false}
        animate={show(state === 'stopped')}
        transition={t}
      />
    </svg>
  )
}
