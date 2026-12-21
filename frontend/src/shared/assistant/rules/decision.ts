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

/** 规则管不管得到这次调用（契约 4.2）。只决定「以后这类……」入口出不出现，不参与规则的判定。
 *  `input` 传人决定那一刻生效的工具输入（编辑过参数的是编辑后的）。会去问规则的工具里只有
 *  电脑操作要看参数：`stop_before_submit` 显式为 `false` 才算「在网页上提交」；没传、为真、
 *  不是布尔值都按停在提交前，不出入口。
 *
 *  这是同一条判据的镜像，三处要一起改：Gateway 的 `ai-gateway/standingRules.ts`
 *  （`describeInput`）、后端的 `src/standing_rules/classify.py`（`derive_action_class`）、这里。 */
export function ruleCoversCall(toolName: string, input: unknown): boolean {
  if (toolName !== 'computer_use_run') return true
  return (input as { stop_before_submit?: unknown } | null)?.stop_before_submit === false
}
