// 常设规则的词表（阶段 4 契约 3.6、4.1、4.2、4.4、5.4），零依赖叶子模块：一个 import 都没有，
// Gateway 和渲染端都直接引用它。权威在 Python `src/standing_rules/models.py`，两边由
// `tests/config/test_standing_rule_vocab_parity.py` 锁住。

/** 动作类别（契约 4.1）。 */
export const STANDING_ACTION_CLASSES = [
  'email.send.internal',
  'email.send.external',
  'teams.send',
  'calendar.rsvp',
  'calendar.reschedule',
  'calendar.delete',
  'notion.agent',
  'browser.submit'
] as const
export type StandingActionClass = (typeof STANDING_ACTION_CLASSES)[number]

/** 能被规则或「本任务内」授权放行的类别（契约 4.3）。往里加类别就是放宽。 */
export const RELEASABLE_ACTION_CLASSES = ['email.send.internal', 'email.send.external'] as const

/** 档位，依次是「不做」「先问我」「不问直接做」「通常不问」。 */
export const STANDING_RULE_LEVELS = ['deny', 'ask', 'allow', 'allow_if'] as const
export type StandingRuleLevel = (typeof STANDING_RULE_LEVELS)[number]

export const STANDING_SCOPE_KINDS = ['global', 'matter', 'agent'] as const
export type StandingScopeKind = (typeof STANDING_SCOPE_KINDS)[number]

/** 硬性清单的代码（契约 4.4 的 F1 到 F7，按顺序）。 */
export const STANDING_FLOOR_CODES = [
  'class_not_releasable',
  'not_owner_present',
  'external_origin',
  'external_content',
  'first_time_external',
  'risky_content',
  'release_rate'
] as const
export type StandingFloorCode = (typeof STANDING_FLOOR_CODES)[number]

/** 要去问规则的工具（契约 4.2）。Gateway 只用名字决定去不去问，类别由后端算。 */
export const STANDING_RULE_TOOLS = [
  'email_prepare_send',
  'teams_prepare_send',
  'calendar_event_rsvp',
  'calendar_event_reschedule',
  'calendar_event_delete',
  'notion_agent_chat',
  'computer_use_run'
] as const

/** 会去问规则的语境模式（契约 3.6、5.2）。 */
export const EVALUATED_CONTEXT_MODES = [
  'manual_chat',
  'untrusted_trigger',
  'cron_headless',
  'im_chat'
] as const

/** 结果不算外部内容的工具（契约 5.4）。往里加工具就是放宽。 */
export const RULE_CLEAN_TOOLS = ['plan_update', 'suggest_followups', 'email_prepare_send'] as const
