// 今日页的加载骨架。做法照 `notifications/NotificationSkeleton.tsx`（同一套材质语言、同一条
// 「几何对不上就是白闪一下再跳版」的纪律），只是把行几何换成 `TodaySectionRow` / `TodayItemRow` 的。
//
// 🔴 骨架只吃**列表体**：开头在数据到达前就能显示，做成骨架等于把已经可用的东西藏起来。
//
// 🔴 动效纯 CSS：复用 index.css 已有的 `.shimmer`（`agents-shimmer` keyframes，无 JS 无 rAF）。
// `prefers-reduced-motion` 的关停沿用 `.notify-skel`（该类只做关停，不带几何）。

import { cn } from '@shared/lib/cn'

const SKELETON_SECTIONS = 2

/** 行内条宽循环表。🔴 固定表而不是 `Math.random()` —— render 期调随机数既违反纯度，也会让
 *  每次重渲染条宽跳动，把「安静地占位」变成「一屏抖动」（NotificationSkeleton 同款裁量）。 */
const ROW_BAR_WIDTHS: ReadonlyArray<{ title: number; time: number; second: number }> = [
  { title: 148, time: 36, second: 262 },
  { title: 116, time: 30, second: 198 },
  { title: 172, time: 42, second: 236 }
]

function Bar({
  w,
  h = 10,
  className
}: {
  w: number | string
  h?: number
  className?: string
}): React.ReactElement {
  return (
    <span
      aria-hidden
      className={cn('notify-skel shimmer block rounded-[4px]', className)}
      style={{ width: w, height: h }}
    />
  )
}

export function TodayListSkeleton(): React.ReactElement {
  return (
    <div aria-hidden data-testid="today-list-skeleton">
      {Array.from({ length: SKELETON_SECTIONS }, (_unused, sectionIndex) => (
        <section key={sectionIndex} className="pt-7">
          <div className="mb-1.5 flex min-h-6 items-center">
            <Bar w={52} h={11} />
          </div>
          {ROW_BAR_WIDTHS.map((bars) => (
            <div key={bars.title} className="flex items-start gap-3 py-[7px]">
              <span
                aria-hidden
                className="notify-skel shimmer mt-px block size-5 shrink-0 rounded-full"
              />
              {/* 高度由**行盒**占住、不由骨架条决定：对上真实行的 text-body 和 text-aux。 */}
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="flex h-[var(--lh-body)] items-center justify-between gap-2">
                  <Bar w={bars.title} h={11} />
                  <Bar w={bars.time} h={9} className="shrink-0 opacity-70" />
                </span>
                <span className="flex h-[var(--lh-aux)] items-center">
                  <Bar w={bars.second} h={9} className="opacity-70" />
                </span>
              </span>
            </div>
          ))}
        </section>
      ))}
    </div>
  )
}
