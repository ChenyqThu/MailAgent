// D7 · AI 建议值签名（跨模块复用件，原型 `cui.jsx::SuggestRow` :98-113）。
//
// 还没采纳的值靠行首的 AI 图标和行尾的「采纳 / 忽略」辨认，已经生效的字段两样都没有。
//
// 首个消费方是通讯录画像卡的建议值区；设计规格 §3 点名它要能被事项的 Agent 提案、
// 邮件摘要的建议动作直接套用，故落在 ui/ 而不是 contacts/。

import { Check, Sparkles } from 'lucide-react'

import { cn } from '@shared/lib/cn'

import { Button } from './button'

export interface SuggestRowProps {
  /** 字段名（11px 弱字，在值上方）。调用方负责 i18n。 */
  label: string
  /** 字段名右侧的标记位（通讯录的「框架外」）。可选 —— 没有就只有 label。 */
  badge?: React.ReactNode
  /** 建议值（13.5→body，长值折行不撑破容器）。 */
  value: string
  adoptLabel: string
  ignoreLabel: string
  /** 写入在途：两钮一起禁（🔒 §4.2 失败要能留在原位，故禁的是入口不是行）。 */
  busy?: boolean
  onAdopt(): void
  onIgnore(): void
  className?: string
}

export function SuggestRow({
  label,
  badge,
  value,
  adoptLabel,
  ignoreLabel,
  busy = false,
  onAdopt,
  onIgnore,
  className
}: SuggestRowProps): React.ReactElement {
  return (
    <div
      className={cn('flex items-start gap-2.5 py-1.5', className)}
    >
      <Sparkles size={13} aria-hidden className="mt-0.5 shrink-0 text-ai" />
      <div className="min-w-0 flex-1">
        <div className="mb-0.5 flex items-center gap-1.5 text-micro text-ink-fg-2">
          {label}
          {badge}
        </div>
        <div className="break-all text-body text-ink-fg">{value}</div>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={onAdopt}>
          <Check aria-hidden />
          {adoptLabel}
        </Button>
        <Button type="button" variant="ghost" size="sm" disabled={busy} onClick={onIgnore}>
          {ignoreLabel}
        </Button>
      </div>
    </div>
  )
}
