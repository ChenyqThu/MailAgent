// 常设规则的 REST 客户端（`/api/standing-rules`，阶段 4 契约 12.1），给设置页和聊天卡用。
// 响应类型取自生成的 openapi.gen.ts，不手抄；请求体在这里声明，字段一律蛇形。
// 判定接口（`/evaluate`）只给 Gateway 用、只收本地令牌，这里没有它。

import type {
  StandingRuleDto,
  StandingRuleHitDto,
  StandingRuleHitListData,
  StandingRuleListData,
  StandingRulePreviewData,
  StandingRuleRevokeData,
  StandingRuleScopeOption,
  StandingTaskGrantDto,
  StandingTaskGrantListData,
  StandingTaskGrantRevokeData
} from '@shared/types/openapi.gen'
import { resolveApiBaseUrl } from '@shared/lib/apiBaseUrl'
import type {
  StandingActionClass,
  StandingRuleLevel,
  StandingScopeKind
} from '@shared/lib/standingRuleVocab'

import { request } from './http_client'

export type {
  StandingRuleDto,
  StandingRuleHitDto,
  StandingRuleHitListData,
  StandingRuleListData,
  StandingRulePreviewData,
  StandingRuleRevokeData,
  StandingRuleScopeOption,
  StandingTaskGrantDto,
  StandingTaskGrantListData,
  StandingTaskGrantRevokeData
}

/** 规则从哪个界面入口建出 */
export type StandingRuleCreatedVia = 'settings' | 'approval_card'

/** 新建规则。没有名字、说明一类的字段：界面按结构化字段用固定文案拼句子。 */
export interface StandingRuleCreateBody {
  action_class: StandingActionClass
  level: StandingRuleLevel
  scope_kind: StandingScopeKind
  scope_matter_id?: number | null
  scope_agent_id?: string | null
  /** 只对两类邮件有意义；空表示不限收件人。服务端规范化成小写裸地址。 */
  recipients?: string[] | null
  created_via: StandingRuleCreatedVia
  /** 从卡建时的工具调用编号，只作审计 */
  created_ref?: string | null
}

/** 预览一张卡能建出什么规则（只读）。tool_name 和 action_class 至少给一个。 */
export interface StandingRulePreviewBody {
  tool_name?: string | null
  action_class?: StandingActionClass | null
  recipients?: string[] | null
  session_id?: number | null
  agent_id?: string | null
}

export interface StandingRuleHitQuery {
  rule_id?: number
  grant_id?: number
  outcome?: 'allowed' | 'denied' | 'asked' | 'floored'
  /** 上一页的 next_cursor */
  before?: number
  /** 缺省 50，最大 200 */
  limit?: number
}

function segment(value: string | number): string {
  return encodeURIComponent(String(value))
}

/** 有效规则，加 30 天内撤销的 */
export function listStandingRules(): Promise<StandingRuleListData> {
  return request(resolveApiBaseUrl(), 'GET', '/standing-rules')
}

export function previewStandingRule(
  body: StandingRulePreviewBody
): Promise<StandingRulePreviewData> {
  return request(resolveApiBaseUrl(), 'POST', '/standing-rules/preview', { body })
}

/** 档位不在本批（400 E_RULE_LEVEL_NOT_ALLOWED）、重复（409 E_RULE_DUPLICATE）、已满（409 E_RULE_LIMIT） */
export function createStandingRule(body: StandingRuleCreateBody): Promise<StandingRuleDto> {
  return request(resolveApiBaseUrl(), 'POST', '/standing-rules', { body })
}

/** 撤销立即生效；同时撤回它放行过、还在排队的信，返回撤回的排队编号。重复撤销幂等。 */
export function revokeStandingRule(ruleId: number): Promise<StandingRuleRevokeData> {
  return request(resolveApiBaseUrl(), 'POST', `/standing-rules/${segment(ruleId)}/revoke`)
}

/** 放行记录（命中记录），新的在前；has_more 为真时用 next_cursor 作 before 翻下一页 */
export function listStandingRuleHits(
  query: StandingRuleHitQuery = {}
): Promise<StandingRuleHitListData> {
  return request(resolveApiBaseUrl(), 'GET', '/standing-rules/hits', { query: { ...query } })
}

/** 有效的「本任务内」授权（未撤销、未过期），新的在前。建授权只由 Gateway 经本地令牌调。 */
export function listStandingTaskGrants(): Promise<StandingTaskGrantListData> {
  return request(resolveApiBaseUrl(), 'GET', '/standing-rules/task-grants')
}

/** 撤销立即生效；同时撤回它放行过、还在排队的信，返回撤回的排队编号。重复撤销幂等。 */
export function revokeStandingTaskGrant(grantId: number): Promise<StandingTaskGrantRevokeData> {
  return request(
    resolveApiBaseUrl(),
    'POST',
    `/standing-rules/task-grants/${segment(grantId)}/revoke`
  )
}
