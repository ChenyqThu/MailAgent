// 详情抽屉里的一行「标签和值」，邮箱日程、事项、Agent 三种详情共用。单独成文件：放在
// EventDetailDrawer 里的话，事项和 Agent 详情要反过来引抽屉，会成环。
//
// 和邮件详情的收件人那几行同一种写法：标签列等宽，行间没有分隔线，分组靠 MetaGroup 的留白。

import type { ReactNode } from 'react'

export function MetaRow({
  label,
  children
}: {
  label: string
  children: ReactNode
}): React.ReactElement {
  return (
    <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-x-3 text-aux leading-6">
      <div className="text-ink-fg-2">{label}</div>
      <div className="min-w-0 break-words text-ink-fg-1">{children}</div>
    </div>
  )
}

/** 一组相关的行。组里的行都没渲染时不占位。 */
export function MetaGroup({ children }: { children: ReactNode }): React.ReactElement {
  return <div className="mb-5 space-y-1 empty:hidden">{children}</div>
}
