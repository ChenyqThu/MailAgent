// 步骤状态图标（设计方案 8.5）。一个 SVG 里只有一个「本体」和一道「弧」，状态之间是同一组形状的连续变化：
//
//   todo    空心圆
//   running 本体退成淡底环，一道弧绕着转
//   stuck   同一道弧停转并裂成虚线（环停止转动，变为虚线）
//   done    本体填成实心圆，弧淡出，勾画出来
//   waiting 环收成强调色圆点
//   stopped 圆收成方块（已停止）
//   failed  同一个方块，失败色
//
// 本体是一个 <rect>：圆 = 宽高等于直径、圆角等于半径；方块 = 小宽高、小圆角。所以圆 ↔ 点 ↔ 方块之间
// 只是 x / y / width / height / rx 在变，不是两个图标交叉淡入淡出。
// 几何（尺寸、圆角）由 motion 补间；颜色、线宽、虚线由 CSS 过渡（agent-activity.css）。两边的时长都是 morph 令牌。
// 这是一个 16 px 的小图标，只重绘不触发布局，所以是「只动 transform 和 opacity」之外唯一的例外。
//
// 减少动效：直接切换，环不转（环的位置固定在 12 点方向）。第 n / N 步的文字由使用方写。

import { motion } from 'motion/react'

import { cn } from '@shared/lib/cn'
import { MOTION_CURVES } from '@shared/lib/motion-tokens'

import { useSharedMotion } from './motion-env'
import type { StepIconProps, StepIconState } from './types'

/** 勾比圆盘晚出现的比例：圆盘填满一阵之后才描线，免得起点先露出一个点。CSS 里的延迟用同一个比例 */
const CHECK_DELAY_RATIO = 0.3

type Geometry = { x: number; y: number; width: number; height: number; rx: number }

const CIRCLE: Geometry = { x: 2.75, y: 2.75, width: 14.5, height: 14.5, rx: 7.25 }
const DOT: Geometry = { x: 5.5, y: 5.5, width: 9, height: 9, rx: 4.5 }
const SQUARE: Geometry = { x: 6, y: 6, width: 8, height: 8, rx: 1.5 }

function bodyGeometry(state: StepIconState): Geometry {
  switch (state) {
    case 'waiting':
      return DOT
    case 'stopped':
    case 'failed':
      return SQUARE
    default:
      return CIRCLE
  }
}

/** 弧跟着本体收缩（等我时环收成点），其余状态在环上 */
function arcRadius(state: StepIconState): number {
  return state === 'waiting' ? 4.5 : state === 'stopped' || state === 'failed' ? 4 : 7.25
}

export function StepIcon({ state, className }: StepIconProps): React.JSX.Element {
  const m = useSharedMotion()
  const t = m.reduced ? m.instant : m.tween('morph')
  const done = state === 'done'
  return (
    <svg
      width={16}
      height={16}
      viewBox="0 0 20 20"
      aria-hidden
      className={cn('aa-si shrink-0', className)}
      data-state={state}
      data-reduced={m.reduced ? 'true' : 'false'}
      style={
        {
          '--aa-si-dur': `${m.ms(m.tokens.morph.duration)}ms`,
          '--aa-si-ease': MOTION_CURVES.standard.css,
          '--aa-si-spin': `${m.ms(m.stepIcon.spinPeriod)}ms`,
          '--aa-si-check-delay': `${CHECK_DELAY_RATIO}`
        } as React.CSSProperties
      }
    >
      <motion.rect
        className="aa-si-body"
        initial={false}
        animate={bodyGeometry(state)}
        transition={t}
      />
      <motion.circle
        className="aa-si-arc"
        cx={10}
        cy={10}
        fill="none"
        strokeLinecap="round"
        initial={false}
        animate={{ r: arcRadius(state) }}
        transition={t}
      />
      <motion.path
        className="aa-si-check"
        d="M6.3 10.3 L8.8 12.7 L13.8 7.6"
        fill="none"
        strokeLinecap="round"
        strokeLinejoin="round"
        initial={false}
        animate={{ pathLength: done ? 1 : 0 }}
        transition={
          m.reduced
            ? m.instant
            : m.tween('morph', { delay: done ? m.tokens.morph.duration * CHECK_DELAY_RATIO : 0 })
        }
      />
    </svg>
  )
}
