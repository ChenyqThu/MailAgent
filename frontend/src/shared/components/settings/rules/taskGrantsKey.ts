import { qk } from '@shared/lib/queryKeys'

export const taskGrantsKey = [...qk.standingRules.all(), 'task-grants'] as const
