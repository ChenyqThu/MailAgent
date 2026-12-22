import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { CalendarDays, Link2, Mail, MessagesSquare, PenLine, type LucideIcon } from 'lucide-react'

import type { TaskSource } from './taskRows'

const SOURCE_ICONS: Record<TaskSource, LucideIcon> = {
  email: Mail,
  teams: MessagesSquare,
  calendar: CalendarDays,
  manual: PenLine,
  other: Link2
}

/** 从哪来：图标加上来源的名字，没有就写是哪一类。 */
export function TaskSourceLabel({
  source,
  children
}: {
  source: TaskSource
  children?: ReactNode
}): React.ReactElement {
  const { t } = useTranslation()
  const Icon = SOURCE_ICONS[source]
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      <Icon size={14} aria-hidden className="shrink-0" />
      {children ?? t(`tasks.source.${source}`)}
    </span>
  )
}
