// 事项页加载骨架屏（task 08-20 P0-2）。做法与措辞全部照通讯录的
// `contacts/ContactSkeleton.tsx` —— 同一套材质语言、同一条「几何对不上就是白闪一下再跳版」
// 的纪律，只是把行几何换成 `MatterList::MatterRow` 的。
//
// 🔴 骨架只吃**列表体 / 详情体**：头部 chrome（搜索框、筛选按钮）在数据到达前就能
// 用，做成骨架等于把可用的东西藏起来（ContactSkeleton 的裁量 7 同款）。整页骨架
// （MattersWorkspaceSkeleton）是例外 —— 那一屏真实组件一个都还没渲染，chrome 也得占位。
//
// 🔴 动效纯 CSS：复用 index.css 已有的 `.shimmer`（`agents-shimmer` keyframes，
// background-position 位移，无 JS、无 rAF）。`prefers-reduced-motion` 的关停挂在本模块自己的
// `.matter-skel` 上，**不动全局 `.shimmer`**（那个类另有十几处消费方，本批无权替它们改行为）。
//
// 🔴 行数按可视高度算而不是固定值：高窗口下画 8 行会被读成「这个库只有 8 件事」。量不到高度
// （happy-dom / 首帧）时回落固定值。

import { useLayoutEffect, useRef, useState } from 'react'

import { cn } from '@shared/lib/cn'

/**
 * 清单行的高度估值（px）。**两个消费方共用这一个数**，别在第二处手抄：
 *   1. 本文件的骨架行高 —— 骨架要跟真实行对齐，不然数据到达时会跳版；
 *   2. `MatterList` 虚拟列表的 `useDynamicRowHeight({ defaultRowHeight })` —— 行真实高度由
 *      ResizeObserver 量出来后覆盖，这个值只影响「还没量到的行」的滚动条长度与首帧窗口大小。
 *
 * 数值来源（`MatterRow` 的实际几何）：上下留白 20 + 标题 20 + 下一步 18 ≈ 58。多数行没有第三行
 * （待审、关注信号），按两行估。
 */
export const MATTER_ROW_HEIGHT_ESTIMATE = 58

/** 量不到可视高度时的回落行数。 */
const FALLBACK_ROW_COUNT = 8

/** 行内条宽循环表（照 ContactSkeleton：固定表而不是 `Math.random()` —— render 期调随机数
 *  既违反纯度，也会让每次重渲染条宽跳动，把「安静地占位」变成「一屏抖动」）。 */
const ROW_BAR_WIDTHS: ReadonlyArray<{ title: number; next: number }> = [
  { title: 148, next: 176 },
  { title: 112, next: 138 },
  { title: 186, next: 152 },
  { title: 132, next: 194 },
  { title: 164, next: 124 },
  { title: 120, next: 168 },
  { title: 176, next: 146 },
  { title: 140, next: 182 }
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
      className={cn('matter-skel shimmer block rounded-[4px]', className)}
      style={{ width: w, height: h }}
    />
  )
}

/** 清单体骨架：行几何（px-4 / py-2.5 / 左侧状态图标 + 两行）与 `MatterRow` 同。 */
export function MatterListSkeleton(): React.ReactElement {
  const hostRef = useRef<HTMLDivElement>(null)
  const [rowCount, setRowCount] = useState(FALLBACK_ROW_COUNT)

  // 形态照 ContactListSkeleton：layout effect 先量一次，再挂 ResizeObserver 跟着量；
  // happy-dom 没有 ResizeObserver → 只量那一次（回落值仍然可用）。
  useLayoutEffect(() => {
    const host = hostRef.current
    if (!host) return undefined
    const measure = (): void => {
      const height = host.clientHeight
      if (height > 0) setRowCount(Math.max(1, Math.ceil(height / MATTER_ROW_HEIGHT_ESTIMATE)))
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return undefined
    const observer = new ResizeObserver(measure)
    observer.observe(host)
    return (): void => observer.disconnect()
  }, [])

  return (
    <div
      ref={hostRef}
      aria-hidden
      className="h-full min-h-0 overflow-hidden"
      data-testid="matter-list-skeleton"
    >
      {Array.from({ length: rowCount }, (_unused, index) => {
        const bars = ROW_BAR_WIDTHS[index % ROW_BAR_WIDTHS.length]!
        return (
          <div
            key={`matter-skel-row-${index}`}
            className="flex gap-2.5 px-4 py-2.5"
            style={{ height: MATTER_ROW_HEIGHT_ESTIMATE }}
          >
            <Bar w={14} h={14} className="ml-[3px] mt-[3px] rounded-full opacity-70" />
            <span className="ml-[3px] flex flex-col gap-2 pt-1">
              <Bar w={bars.title} h={12} />
              <Bar w={bars.next} h={10} className="opacity-70" />
            </span>
          </div>
        )
      })}
    </div>
  )
}

/** 详情体骨架：几何跟随 `MatterDetail`（标题栏留白、标题、目标、状态、入口一行、任务列表）。 */
export function MatterDetailSkeleton(): React.ReactElement {
  return (
    <div
      aria-hidden
      className="h-full min-h-0 overflow-hidden"
      data-testid="matter-detail-skeleton"
    >
      <div className="mx-auto max-w-[776px] px-10 pt-[52px] max-[1180px]:px-7">
        <Bar w={216} h={20} />
        <Bar w={264} h={11} className="mt-5 opacity-70" />
        <Bar w="58%" h={11} className="mt-4 opacity-70" />
        <div className="mt-6 flex items-center gap-5">
          {[38, 48, 38, 92].map((width, index) => (
            <Bar key={`matter-skel-entry-${index}`} w={width} h={10} className="opacity-70" />
          ))}
        </div>
        <Bar w={48} h={10} className="mt-10 opacity-70" />
        {[212, 168, 244, 136, 190].map((width, index) => (
          <span key={`matter-skel-item-${index}`} className="mt-[18px] flex items-center gap-2.5">
            <Bar w={18} h={18} className="rounded-full opacity-70" />
            <Bar w={width} h={11} />
            <span aria-hidden className="flex-1" />
            <Bar w={20} h={20} className="rounded-full opacity-70" />
          </span>
        ))}
      </div>
    </div>
  )
}

/**
 * 整页骨架 —— `/chat/config` 还没回来（事项总闸未知）时用它顶住那一屏。
 *
 * 🔴 只在**未知**时出；确定「事项已禁用」时仍然渲染 null（骨架的意思是「马上就有内容」，
 * 对一个关掉的模块永远等不到，那是欺骗）。判据在 MattersWorkspace。
 */
export function MattersWorkspaceSkeleton(): React.ReactElement {
  return (
    <div aria-hidden className="flex h-full min-h-0 flex-col" data-testid="matters-skeleton">
      <div className="grid min-h-0 flex-1 grid-cols-[336px_minmax(420px,1fr)] max-[880px]:grid-cols-1">
        <div className="flex min-h-0 flex-col border-r border-ink-border bg-ink-1/55">
          {/* 列表头占位：单行 42px = py-1.5(6) + 行 30 + py-1.5(6)，条位照 MatterViewNav 的
              标题 + 右端「新建」。 */}
          <div className="flex h-[42px] shrink-0 items-center gap-3 border-b border-ink-border px-3.5">
            <Bar w={36} h={14} />
            <Bar w={52} h={14} className="ml-auto opacity-70" />
          </div>
          <div className="min-h-0 flex-1">
            <MatterListSkeleton />
          </div>
        </div>
        <div className="min-h-0 max-[880px]:hidden">
          <MatterDetailSkeleton />
        </div>
      </div>
    </div>
  )
}
