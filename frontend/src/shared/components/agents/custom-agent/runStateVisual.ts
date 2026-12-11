import type { AgentRunState } from '@shared/api/types'
import type { AnimatedBadgeStatus } from '@shared/components/ui/animated-badge'

interface RunVisual {
  labelKey: string
  status: AnimatedBadgeStatus
  pulse?: boolean
}

/** 运行状态的文案和色调，徽标（RunStateBadge）和记录列共用。Record 保证后端新增状态时这里
 *  编译报错，不会漏配。 */
export const RUN_STATE_VISUAL: Record<AgentRunState, RunVisual> = {
  queued: { labelKey: 'agents.custom.runs.state.queued', status: 'neutral' },
  running: { labelKey: 'agents.custom.runs.state.running', status: 'loading', pulse: true },
  completed: { labelKey: 'agents.custom.runs.state.completed', status: 'success' },
  skipped: { labelKey: 'agents.custom.runs.state.skipped', status: 'neutral' },
  paused_pending: { labelKey: 'agents.custom.runs.state.pausedPending', status: 'warning' },
  paused_expired: { labelKey: 'agents.custom.runs.state.pausedExpired', status: 'neutral' },
  paused_approved: { labelKey: 'agents.custom.runs.state.pausedApproved', status: 'success' },
  paused_rejected: { labelKey: 'agents.custom.runs.state.pausedRejected', status: 'danger' },
  failed: { labelKey: 'agents.custom.runs.state.failed', status: 'danger' }
}
