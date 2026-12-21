import type { CardPhase } from '../tools/_cardShell.lib'

/** 人对一张审批卡的决定。只有 assistant-ui 的审批记录里写明批准或拒绝才算：还在等、没有审批
 *  记录（重载历史后，可能是免卡执行）都不算；已过期的审批即使记录里带着批准也不算。 */
export function ruleDecisionOf(
  phase: CardPhase,
  approval: { approved?: boolean } | undefined
): 'approved' | 'rejected' | null {
  if (phase === 'expired') return null
  if (approval?.approved === true) return 'approved'
  if (approval?.approved === false) return 'rejected'
  return null
}
