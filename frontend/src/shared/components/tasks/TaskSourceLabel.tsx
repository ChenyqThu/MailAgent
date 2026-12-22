import type { ComponentType, ReactNode } from 'react'
import { useTranslation } from 'react-i18next'

import {
  CalendarDaysIcon,
  Link2Icon,
  MailIcon,
  MessagesSquareIcon,
  PencilIcon,
  type AnimatedIconProps
} from '@shared/components/icons'

import type { TaskSource } from './taskRows'

const SOURCE_ICONS: Record<TaskSource, ComponentType<AnimatedIconProps>> = {
  email: MailIcon,
  teams: MessagesSquareIcon,
  calendar: CalendarDaysIcon,
  manual: PencilIcon,
  other: Link2Icon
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
      <Icon size={14} active={false} />
      {children ?? t(`tasks.source.${source}`)}
    </span>
  )
}
