import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { cn } from '@shared/lib/cn'
import { matterTitle } from '@shared/lib/matterTitle'

import { useMatterNavigation } from '../matters/navigation'
import type { TaskMatterRef } from './taskRows'

/** 去任务所在的事项。带上任务编号时，事项页打开后展开那一条。 */
export function MatterLink({
  matter,
  itemId,
  className
}: {
  matter: TaskMatterRef
  itemId?: number
  className?: string
}): React.ReactElement {
  const { t } = useTranslation()
  const navigate = useNavigate()
  return (
    <a
      href="#/matters"
      onClick={(event) => {
        event.preventDefault()
        useMatterNavigation.getState().open(matter.publicId, { itemId })
        void navigate({ to: '/matters' })
      }}
      className={cn(
        'min-w-0 rounded-[var(--r-ctl)] underline-offset-2 hover:text-ink-fg hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70',
        className
      )}
    >
      {matterTitle(matter.title, matter.builtin, t)}
    </a>
  )
}
