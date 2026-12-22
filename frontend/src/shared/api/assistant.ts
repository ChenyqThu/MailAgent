// 助手主动层的 REST 客户端（`/api/assistant` 和行动项归属，阶段 2 契约 9.4）。
// 类型取自生成的 openapi.gen.ts，不手抄。写接口带 mutation 信封和同值的 Idempotency-Key
// 头（照 api/matters.ts 的 mutationRequest）；建议三个出口的幂等由服务端按建议 id 推出，
// 这里的键只为满足信封。

import type {
  AmbientCatchUpDto,
  AmbientData,
  AssistantActivityData,
  BriefData,
  BriefEntryDto,
  BriefSeenData,
  CatchUpSeenData,
  DecisionCloseItemDto,
  ItemDraftData,
  MatterItemClosuresData,
  MatterItemOwnerData,
  ProactiveMetricsData,
  ProactiveSettingsDto,
  ProactiveStatusData,
  QuickAddData,
  SuggestionMutationData
} from '@shared/types/openapi.gen'
import { resolveApiBaseUrl } from '@shared/lib/apiBaseUrl'

import { request } from './http_client'

export type {
  AmbientCatchUpDto,
  AmbientData,
  AssistantActivityData,
  BriefData,
  BriefEntryDto,
  BriefSeenData,
  CatchUpSeenData,
  DecisionCloseItemDto,
  ItemDraftData,
  MatterItemClosuresData,
  MatterItemOwnerData,
  ProactiveMetricsData,
  ProactiveSettingsDto,
  ProactiveStatusData,
  QuickAddData,
  SuggestionMutationData
}

/** 「我来做」还是「交给助手」 */
export type AssistantOwner = 'me' | 'agent'

let fallbackKeyCounter = 0

function idempotencyKey(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID()
  }
  fallbackKeyCounter += 1
  return `assistant-${Date.now()}-${fallbackKeyCounter}`
}

function mutationRequest(fields: object = {}): {
  body: Record<string, unknown>
  headers: Record<string, string>
} {
  const key = idempotencyKey()
  return {
    body: { ...fields, mutation: { source: 'desktop_ui', idempotency_key: key } },
    headers: { 'Idempotency-Key': key }
  }
}

function segment(value: string | number): string {
  return encodeURIComponent(String(value))
}

/** 开始：建出行动项（kind='matter' 先建事项），交给助手时立即派发一次 */
export function startSuggestion(
  suggestionId: number,
  owner: AssistantOwner
): Promise<SuggestionMutationData> {
  return request(
    resolveApiBaseUrl(),
    'POST',
    `/assistant/suggestions/${segment(suggestionId)}/start`,
    mutationRequest({ owner })
  )
}

/** 稍后：服务端推到下一个本地日的简报时刻 */
export function laterSuggestion(suggestionId: number): Promise<SuggestionMutationData> {
  return request(
    resolveApiBaseUrl(),
    'POST',
    `/assistant/suggestions/${segment(suggestionId)}/later`,
    mutationRequest()
  )
}

/** 不需要：终态，没有服务端撤销 */
export function declineSuggestion(suggestionId: number): Promise<SuggestionMutationData> {
  return request(
    resolveApiBaseUrl(),
    'POST',
    `/assistant/suggestions/${segment(suggestionId)}/decline`,
    mutationRequest()
  )
}

/** 接受整理收集箱的提议：新建事项并把同主题的任务移过去；有任务移不走是 409 E_ITEM_MOVE_BLOCKED */
export function organizeSuggestion(suggestionId: number): Promise<SuggestionMutationData> {
  return request(
    resolveApiBaseUrl(),
    'POST',
    `/assistant/suggestions/${segment(suggestionId)}/organize`,
    mutationRequest()
  )
}

/** 撤销已经开始的建议，助手自己加进清单的也一样：取消派发、删掉任务。重复调用不出错 */
export function undoSuggestion(suggestionId: number): Promise<SuggestionMutationData> {
  return request(
    resolveApiBaseUrl(),
    'POST',
    `/assistant/suggestions/${segment(suggestionId)}/undo`,
    mutationRequest()
  )
}

function itemDraft(draftId: number, verb: string, fields: object = {}): Promise<ItemDraftData> {
  return request(
    resolveApiBaseUrl(),
    'POST',
    `/assistant/item-drafts/${segment(draftId)}/${verb}`,
    mutationRequest(fields)
  )
}

/**
 * 发送助手写好的回信，body 是当场改过的正文。进延迟队列，undo_ms 内可以撤回。
 * 不能发时 409，错误的 data.reason 是原因。只给用户按下「发送」时调用
 */
export function sendItemDraft(draftId: number, body?: string): Promise<ItemDraftData> {
  return itemDraft(draftId, 'send', body === undefined ? {} : { body })
}

/** 窗口内撤回，回信回到等发送 */
export function undoItemDraftSend(draftId: number): Promise<ItemDraftData> {
  return itemDraft(draftId, 'undo')
}

/** 窗口过后问发出去没有；发出了服务端顺手把任务标完成 */
export function settleItemDraft(draftId: number): Promise<ItemDraftData> {
  return itemDraft(draftId, 'settle')
}

/** 不用这份回信，任务不动 */
export function dropItemDraft(draftId: number): Promise<ItemDraftData> {
  return itemDraft(draftId, 'drop')
}

export function getProactiveSettings(): Promise<ProactiveSettingsDto> {
  return request(resolveApiBaseUrl(), 'GET', '/assistant/settings')
}

/** 部分补丁，返回合并后的全量；未知键或非法值是 400 E_INVALID_ARG，消息以键名开头 */
export function updateProactiveSettings(
  patch: Partial<ProactiveSettingsDto>
): Promise<ProactiveSettingsDto> {
  return request(resolveApiBaseUrl(), 'PUT', '/assistant/settings', { body: patch })
}

/** 改行动项归属；改成交给助手且没有活跃派发时服务端顺带派发一次 */
export function setItemOwner(
  matterId: string,
  itemId: number,
  owner: AssistantOwner
): Promise<MatterItemOwnerData> {
  return request(
    resolveApiBaseUrl(),
    'POST',
    `/matters/${segment(matterId)}/items/${segment(itemId)}/owner`,
    mutationRequest({ owner })
  )
}

/**
 * 对确认关闭卡作答：关闭或「不用了」。items 可以直接传卡片的 close.items，这里只取两个编号
 * （请求模型不收别的键）。服务端逐条重新核对，不符合条件的进 skipped；一条都没处理成是
 * 409 E_INVALID_STATE。
 */
export function answerItemClosures(
  matterId: string,
  decision: 'close' | 'decline',
  items: readonly Pick<DecisionCloseItemDto, 'item_id' | 'dispatch_id'>[]
): Promise<MatterItemClosuresData> {
  return request(
    resolveApiBaseUrl(),
    'POST',
    `/matters/${segment(matterId)}/item-closures`,
    mutationRequest({
      decision,
      items: items.map(({ item_id, dispatch_id }) => ({ item_id, dispatch_id }))
    })
  )
}

/** 某个本地日的简报（缺省今天，按设置时区）；还没生成时 run_id 为 null、top 为空 */
export function getBrief(day?: string): Promise<BriefData> {
  return request(resolveApiBaseUrl(), 'GET', '/assistant/brief', { query: { day } })
}

/** 收起简报条；重复调用返回第一次的时刻 */
export function markBriefSeen(runId: number): Promise<BriefSeenData> {
  return request(resolveApiBaseUrl(), 'POST', `/assistant/brief/${segment(runId)}/seen`)
}

export function getProactiveStatus(): Promise<ProactiveStatusData> {
  return request(resolveApiBaseUrl(), 'GET', '/assistant/status')
}

/** 上一个工作日下班以来看过多少，今天没有先问就做了什么（新的在前） */
export function getAssistantActivity(): Promise<AssistantActivityData> {
  return request(resolveApiBaseUrl(), 'GET', '/assistant/activity')
}

/** 最近 days 个本地日（1 到 30，缺省 7，含今天）的度量，新的在前 */
export function getProactiveMetrics(days?: number): Promise<ProactiveMetricsData> {
  return request(resolveApiBaseUrl(), 'GET', '/assistant/metrics', { query: { days } })
}

/** 快速添加：把一段话拆成助手建议，返回这次建出的 start 卡；fallback 为真时是按行拆的 */
export function quickAdd(text: string): Promise<QuickAddData> {
  return request(resolveApiBaseUrl(), 'POST', '/assistant/quick-add', mutationRequest({ text }))
}

/** 托盘和补课共用的只读汇总：需要我的卡数、助手在做的派发数、在场、离开期间的新事 */
export function getAmbient(): Promise<AmbientData> {
  return request(resolveApiBaseUrl(), 'GET', '/assistant/ambient')
}

/** 收起补课行；没有离开记录时也成功 */
export function markCatchUpSeen(): Promise<CatchUpSeenData> {
  return request(resolveApiBaseUrl(), 'POST', '/assistant/catch-up/seen')
}
