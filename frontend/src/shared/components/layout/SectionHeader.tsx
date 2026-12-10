// 侧栏 / 右栏的分节标签走 i18n，中文界面显示中文。11px 等宽字号放中文会发糊
// （lint 规则 no-cjk-in-mono-size 守着这一条），所以中文界面经 `useCjkMonoSwap`
// 换成同层级的中文安全字号，英文界面保持大写等宽。只有 AIBadge 这类品牌标识保留英文。

import { cn } from '@shared/lib/cn'

interface Props {
  /** 已本地化的标签文字（英文界面显示为大写等宽）。数字尾巴走 `count`（如 "8 / 11"）。 */
  label: string
  count?: string | number
  className?: string
}

export function SectionHeader({ label, count, className }: Props): React.ReactElement {
  return (
    <div
      className={cn(
        'flex items-baseline justify-between px-3 pt-4 pb-1.5',
        'text-micro font-mono uppercase tracking-widest text-ink-fg-2 select-none',
        className
      )}
    >
      <span>{label}</span>
      {count !== undefined && <span className="font-mono tabular-nums text-ink-fg-3">{count}</span>}
    </div>
  )
}
