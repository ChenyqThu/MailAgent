import { useTranslation } from 'react-i18next'

import type { AgentRunState } from '@shared/api/types'
import { AnimatedBadge } from '@shared/components/ui/animated-badge'

import { RUN_STATE_VISUAL } from './runStateVisual'

export function RunStateBadge({ state }: { state: AgentRunState }): React.ReactElement {
  const { t } = useTranslation()
  const v = RUN_STATE_VISUAL[state]
  return (
    <AnimatedBadge status={v.status} pulse={v.pulse} contentKey={state}>
      {t(v.labelKey)}
    </AnimatedBadge>
  )
}
