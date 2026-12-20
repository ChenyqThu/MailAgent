// 托盘图标（spec §8.6）：菜单栏里的单色小图标，三态 + 免打扰角标。
//
//   calm       平静：只有头和两只眼睛
//   working    工作中：右上角一个小环（缺口的环，像进度）
//   attention  需要我：右上角一个实心圆点
//   dnd        免打扰：右下角加月牙角标（可叠在任何一态上）
//
// 单色：全部用 currentColor，眼睛、角标周围的空隙都是真正的镂空（mask），
// 所以放在深色或浅色菜单栏上都成立，也能直接当 macOS 的模板图片（template image）导出。
// 形状而不是颜色区分状态：环 / 点 / 无，和 AssistantMark 减少动效时的做法一致。
// 画布 24 × 24，按 16、18、22 px 缩放；角标的尺寸是照 16 px 下仍然清楚来定的。

import { useId } from 'react'

import type { AssistantState } from '@shared/agent-activity'
import { cn } from '@shared/lib/cn'

import { useLabMotion } from '../../lab'
import './tray-glyph.css'

export type TrayState = 'calm' | 'working' | 'attention'
export type TraySize = 16 | 18 | 22

export const TRAY_STATES: readonly TrayState[] = ['calm', 'working', 'attention']

export const TRAY_STATE_NAME: Record<TrayState, string> = {
  calm: '平静',
  working: '工作中',
  attention: '需要我'
}

/**
 * 助手标记的八种状态 → 托盘图标的三态。
 * 等我、出错都是「需要我去看」，用圆点；查看中、执行中、写稿中、卡住都还在工作，用环；
 * 休息、完成回到平静。
 */
export function trayStateFor(state: AssistantState): TrayState {
  switch (state) {
    case 'waiting':
    case 'error':
      return 'attention'
    case 'checking':
    case 'running':
    case 'drafting':
    case 'stuck':
      return 'working'
    default:
      return 'calm'
  }
}

export interface TrayGlyphProps {
  state: TrayState
  /** 边长，缺省 18 */
  size?: TraySize
  /** 免打扰：右下角加月牙 */
  dnd?: boolean
  /** 工作中的环是否转动。菜单栏图标本来就不该常动，缺省 false；减少动效时恒为 false */
  animated?: boolean
  className?: string
  /** 无障碍名称，缺省按状态给 */
  title?: string
}

// 24 × 24 画布里的几何
const HEAD = { cx: 10.2, cy: 13.6, r: 7.9 }
const EYES = [
  { cx: 7.5, cy: 13.2, rx: 1.4, ry: 2.2 },
  { cx: 12.9, cy: 13.2, rx: 1.4, ry: 2.2 }
]
const BADGE = { cx: 18.4, cy: 5.6 }
const MOON = { cx: 19.2, cy: 19.2 }
const HALO = 1.55

export function TrayGlyph({
  state,
  size = 18,
  dnd = false,
  animated = false,
  className,
  title
}: TrayGlyphProps): React.JSX.Element {
  const m = useLabMotion()
  const rawId = useId()
  const id = rawId.replace(/[^a-zA-Z0-9_-]/g, '')
  const spin = animated && !m.reduced && state === 'working'

  const ringR = 3.45
  const ringW = 2.1
  const dotR = 4
  const badgeHalo = state === 'attention' ? dotR + HALO : state === 'working' ? ringR + ringW / 2 + HALO : 0
  const moonR = 4

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      className={cn('tg-root shrink-0', className)}
      data-spin={spin ? 'true' : 'false'}
      data-state={state}
      data-dnd={dnd ? 'true' : 'false'}
      role="img"
      aria-label={title ?? `${TRAY_STATE_NAME[state]}${dnd ? '，免打扰' : ''}`}
    >
      <defs>
        {/* 头：挖掉眼睛，并在角标周围留出空隙 */}
        <mask id={`tg-head-${id}`} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
          <rect width="24" height="24" fill="white" />
          {EYES.map((e, i) => (
            <ellipse key={i} cx={e.cx} cy={e.cy} rx={e.rx} ry={e.ry} fill="black" />
          ))}
          {badgeHalo > 0 ? <circle cx={BADGE.cx} cy={BADGE.cy} r={badgeHalo} fill="black" /> : null}
          {dnd ? <circle cx={MOON.cx} cy={MOON.cy} r={moonR + HALO} fill="black" /> : null}
        </mask>
        {/* 月牙：圆减去一个偏移的圆 */}
        <mask id={`tg-moon-${id}`} maskUnits="userSpaceOnUse" x="0" y="0" width="24" height="24">
          <rect width="24" height="24" fill="white" />
          <circle cx={MOON.cx + 1.55} cy={MOON.cy - 1.35} r={moonR * 0.74} fill="black" />
        </mask>
      </defs>

      <circle
        cx={HEAD.cx}
        cy={HEAD.cy}
        r={HEAD.r}
        fill="currentColor"
        mask={`url(#tg-head-${id})`}
      />

      {state === 'attention' ? (
        <circle cx={BADGE.cx} cy={BADGE.cy} r={dotR} fill="currentColor" />
      ) : null}

      {state === 'working' ? (
        <g className="tg-ring" transform={`translate(${BADGE.cx} ${BADGE.cy})`}>
          <g className="tg-spin">
            <circle
              r={ringR}
              fill="none"
              stroke="currentColor"
              strokeWidth={ringW}
              strokeLinecap="round"
              strokeDasharray={`${2 * Math.PI * ringR * 0.76} ${2 * Math.PI * ringR}`}
            />
          </g>
        </g>
      ) : null}

      {dnd ? (
        <circle
          cx={MOON.cx}
          cy={MOON.cy}
          r={moonR}
          fill="currentColor"
          mask={`url(#tg-moon-${id})`}
        />
      ) : null}
    </svg>
  )
}
