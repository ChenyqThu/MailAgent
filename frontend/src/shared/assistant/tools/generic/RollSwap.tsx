// beui `components/motion/action-swap-roll` 的收编，tool-result 专属（登记见 docs/motion-gsap.md
// 末尾「beui 收编组件登记表」）。同 slot 的内容变化时：旧的向上滚出、新的从下滚入。
// 换层用 agent-activity 的共享实现 `SwapLayer`（事项页的 SwapLine 也走它），这里只给裁剪盒和位移。
//
// 🔴 与上游的两处**有意**偏差（都是本仓红线，不是漏抄）：
//   ① **无 blur。** 上游 roll 的 enter/exit 都带 `filter: blur(3px)`。DESIGN.md §8
//      「`.icon-swap` cross-fade … No blur — filter is never transitioned」是全仓红线
//      （motion-gsap.md §9.2 称其为「§1 的零 filter 红线」—— 连 `mask` 都要单独写一句
//      豁免才敢用）。所以这里只动 opacity + y，一个 filter 也不过渡。
//   ② **不测量宽度。** 上游 `ActionSwapText` 挂一个隐藏 span 量 offsetWidth、再把两层绝对
//      定位叠起来 + `width` 过渡。这里改用 `AnimatePresence mode="popLayout"`：进场层留在
//      正常流里决定盒子尺寸，退场层由 motion 自己提成 absolute —— 与本仓已收编的
//      `ui/animated-badge.tsx` 同款，少一个 useLayoutEffect，也不会把父级的
//      truncate / min-w-0 布局用写死的 px 宽度顶掉。
//
// 弹簧取 swap 令牌（经 `useSharedMotion`），进退场同一条。
//
// reduced-motion → **直接渲染 children**（`reducedSwap="replace"`：不挂 AnimatePresence），即「直接替换」。
// 不是「duration:0 的 AnimatePresence」：那样退场层仍会短暂留在 DOM 里，而 reduce 用户要的
// 是结构上就没有第二层。事项页 SwapLine 在减少动效下保留淡变，聊天侧不取那种。

import { SwapLayer, useSharedMotion } from '@shared/agent-activity'
import { cn } from '@shared/lib/cn'

export interface RollSwapProps {
  /** slot 身份 —— 值变了才算「换了内容」，同值重渲不重放动画。 */
  value: string
  children: React.ReactNode
  /** 外层（裁剪盒）类名。 */
  className?: string
  /** 内层（滚动层）类名。 */
  layerClassName?: string
}

export function RollSwap({
  value,
  children,
  className,
  layerClassName
}: RollSwapProps): React.JSX.Element {
  const { reduced } = useSharedMotion()
  return (
    <span
      data-roll-swap={reduced ? 'off' : 'on'}
      // overflow-hidden 是「roll」的裁剪盒：没有它滚入/滚出会溢出到相邻行。
      className={
        reduced ? className : cn('relative inline-grid overflow-hidden align-bottom', className)
      }
    >
      <SwapLayer
        value={value}
        rise="90%"
        reducedSwap="replace"
        layerData={{ 'data-roll-layer': value }}
        className={cn(
          'col-start-1 row-start-1 inline-flex items-center will-change-[opacity,transform]',
          layerClassName
        )}
      >
        {children}
      </SwapLayer>
    </span>
  )
}
