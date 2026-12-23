// 通知面板加载骨架屏。做法与措辞全部照 `contacts/ContactSkeleton.tsx` / `matters/
// MatterSkeleton.tsx` —— 同一套材质语言、同一条「几何对不上就是白闪一下再跳版」的纪律，
// 只是把行几何换成 `NotificationPanel::NotificationRow` 的。
//
// 🔴 骨架只吃**列表体**：头部（标题 / 未读数 /「更多」）与 tab 行在数据到达前就能用，
// 做成骨架等于把可用的东西藏起来。
//
// 🔴 动效纯 CSS：复用 index.css 已有的 `.shimmer`（`agents-shimmer` keyframes，
// background-position 位移，无 JS、无 rAF）。`prefers-reduced-motion` 的关停挂在本模块自己的
// `.notify-skel` 上，**不动全局 `.shimmer`**（那个类另有十几处消费方，本批无权替它们改行为）。
//
// 行数固定 4（不量可视高度）：面板是定高浮层，列表体 `max-h-[440px]`，不像通讯录/
// 事项那样铺满整屏 —— 4 行（4×61 ≈ 244px）与空态的 `min-h-[180px]` 同量级，加载→空态/有数据
// 之间面板不会大跳。

import { cn } from '@shared/lib/cn'

/** 骨架行数。见文件头注：贴着空态的 min-h，不是「随手取个 8」。 */
const SKELETON_ROW_COUNT = 4

/** 行内条宽循环表。🔴 固定表而不是 `Math.random()` —— render 期调随机数既违反纯度，也会让
 *  每次重渲染条宽跳动，把「安静地占位」变成「一屏抖动」（ContactSkeleton 同款裁量）。 */
const ROW_BAR_WIDTHS: ReadonlyArray<{ title: number; time: number; body: number }> = [
  { title: 132, time: 34, body: 196 },
  { title: 108, time: 28, body: 164 },
  { title: 156, time: 38, body: 212 },
  { title: 120, time: 30, body: 180 }
]

/** 一根骨架条。圆角固定 4 —— 骨架条不是控件，不占 v3 四档圆角的语义位（同 ContactSkeleton）。 */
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

export function NotificationListSkeleton(): React.ReactElement {
  return (
    <div aria-hidden data-testid="notification-list-skeleton">
      {Array.from({ length: SKELETON_ROW_COUNT }, (_unused, index) => {
        const bars = ROW_BAR_WIDTHS[index % ROW_BAR_WIDTHS.length]!
        return (
          <div
            key={`notify-skel-row-${index}`}
            // 几何照 `NotificationRow`：离边 6px，左 16 右 40，20px 图标槽、10px 间隔，两行都是 20px 行高。
            className={cn(
              'mx-1.5 flex items-start gap-2.5 py-2.5 pl-4 pr-10',
              'border-b border-[var(--hairline)] last:border-b-0'
            )}
          >
            <span className="grid size-5 shrink-0 place-items-center">
              <Bar w={16} h={16} />
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="flex h-5 items-center justify-between gap-2">
                <Bar w={bars.title} h={11} />
                <Bar w={bars.time} h={9} className="shrink-0 opacity-70" />
              </span>
              <span className="flex h-5 items-center">
                <Bar w={bars.body} h={9} className="opacity-70" />
              </span>
            </span>
          </div>
        )
      })}
    </div>
  )
}
