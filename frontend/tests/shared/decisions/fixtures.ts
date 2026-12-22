// 读模型 GET /api/decisions 的 DTO 形状固定数据：七种类型、两种审批来源、answerable 三种取值。
// 名字和标题都是虚构的。

import type { DecisionItemDto, DecisionListData } from '../../../src/shared/decisions/types'

const T0 = Date.UTC(2026, 11, 18, 16, 0)

const BASIS = {
  matter_version: 7,
  anchored_matter_version: 7,
  source_updated_at_ms: T0,
  attempt: null
}

const MATTER = {
  public_id: 'MAT-0012',
  title: '门店网络升级',
  priority: 'p1' as const,
  builtin: null
}

function viaNone(route: DecisionItemDto['answer_via']['route']): DecisionItemDto['answer_via'] {
  return {
    route,
    matter_public_id: null,
    update_id: null,
    signal_id: null,
    dispatch_id: null,
    session_id: null,
    expected_version: null,
    suggestion_id: null,
    draft_id: null
  }
}

export const reviewDto: DecisionItemDto = {
  id: 'proposal:41',
  kind: 'review',
  bucket: 'waiting',
  urgency: 'info',
  waiting_since_ms: T0,
  answerable: 'yes',
  answerable_reason: null,
  matter: MATTER,
  basis: BASIS,
  answer_via: {
    ...viaNone('matter_update_review'),
    matter_public_id: 'MAT-0012',
    update_id: 41,
    expected_version: 7
  },
  source_ref: { table: 'matter_update', row_id: 41 },
  review: {
    update_id: 41,
    summary: '截止顺延到下周二，加上法务干系人',
    change_count: 3,
    confidence: 0.82,
    created_by_kind: 'agent',
    agent_run_id: 9
  },
  reminder: null,
  answer: null,
  approve: null,
  start: null,
  close: null,
  send: null
}

export const reminderDto: DecisionItemDto = {
  id: 'signal:77',
  kind: 'reminder',
  bucket: 'waiting',
  urgency: 'warn',
  waiting_since_ms: T0 - 3_600_000,
  answerable: 'yes',
  answerable_reason: null,
  matter: { public_id: 'MAT-0031', title: '下季度预算编制', priority: 'p0', builtin: null },
  basis: { ...BASIS, matter_version: 3, anchored_matter_version: null },
  answer_via: {
    ...viaNone('matter_attention_triage'),
    matter_public_id: 'MAT-0031',
    signal_id: 77
  },
  source_ref: { table: 'matter_attention', row_id: 77 },
  review: null,
  reminder: {
    signal_id: 77,
    attention_kind: 'deadline_near',
    reason: { code: 'deadline_near', params: { days: 2 } },
    recurrence_no: 1,
    last_observed_at_ms: T0
  },
  answer: null,
  approve: null,
  start: null,
  close: null,
  send: null
}

export const answerDto: DecisionItemDto = {
  id: 'dispatch:5',
  kind: 'answer',
  bucket: 'waiting',
  urgency: 'warn',
  waiting_since_ms: T0 - 600_000,
  answerable: 'yes',
  answerable_reason: null,
  matter: { public_id: 'MAT-0044', title: '季度方案评审', priority: 'p1', builtin: null },
  basis: { ...BASIS, attempt: 1 },
  answer_via: {
    ...viaNone('matter_dispatch_answer'),
    matter_public_id: 'MAT-0044',
    dispatch_id: 5
  },
  source_ref: { table: 'matter_item_dispatch', row_id: 5 },
  review: null,
  reminder: null,
  answer: {
    dispatch_id: 5,
    item_id: 12,
    item_title: '看板数据用哪个口径',
    item_kind: 'task',
    question: '周报看板上客流有两个口径，用哪个',
    options: ['按门店汇总', '按时段汇总'],
    attempt_count: 1,
    executor_id: 'assistant'
  },
  approve: null,
  start: null,
  close: null,
  send: null
}

export const approveRunDto: DecisionItemDto = {
  id: 'run:301',
  kind: 'approve',
  bucket: 'waiting',
  urgency: 'warn',
  waiting_since_ms: T0 - 120_000,
  answerable: 'yes',
  answerable_reason: null,
  matter: null,
  basis: { ...BASIS, matter_version: null, anchored_matter_version: null },
  answer_via: { ...viaNone('approval_session'), session_id: 88 },
  source_ref: { table: 'async_jobs', row_id: 301 },
  review: null,
  reminder: null,
  answer: null,
  approve: {
    approval_source: 'agent_run',
    session_id: 88,
    tool_name: 'email_archive',
    destructive: true,
    paused_at_ms: T0 - 120_000,
    job_id: 301,
    agent_id: 'weekly-report',
    agent_title: '周报整理',
    run_state: 'paused_pending',
    trigger_kind: 'cron',
    trigger_fired_at_iso: '2026-12-18T15:58:00Z',
    session_title: null,
    session_origin: null
  },
  start: null,
  close: null,
  send: null
}

export const approveChatDto: DecisionItemDto = {
  id: 'chat:64',
  kind: 'approve',
  bucket: 'waiting',
  urgency: 'warn',
  waiting_since_ms: T0 - 60_000,
  answerable: 'yes',
  answerable_reason: null,
  matter: MATTER,
  basis: { ...BASIS, matter_version: null, anchored_matter_version: null },
  answer_via: { ...viaNone('approval_session'), session_id: 64 },
  source_ref: { table: 'ai_chat_sessions', row_id: 64 },
  review: null,
  reminder: null,
  answer: null,
  approve: {
    approval_source: 'chat_session',
    session_id: 64,
    tool_name: 'some_unknown_tool',
    destructive: false,
    paused_at_ms: T0 - 60_000,
    job_id: null,
    agent_id: null,
    agent_title: null,
    run_state: null,
    trigger_kind: null,
    trigger_fired_at_iso: null,
    session_title: '<b>整理报价</b>',
    session_origin: 'interactive'
  },
  start: null,
  close: null,
  send: null
}

/** Gateway 确认查不到这次审批：agent_run 留在 waiting，answerable='no'（读模型 Q1 选 A） */
export const approveGoneDto: DecisionItemDto = {
  ...approveRunDto,
  id: 'run:302',
  answerable: 'no',
  answerable_reason: 'approval_gone',
  source_ref: { table: 'async_jobs', row_id: 302 }
}

/** Gateway 不可达：留在 waiting，answerable='unknown'，不得出批准按钮（S4） */
export const approveUnknownDto: DecisionItemDto = {
  ...approveChatDto,
  id: 'chat:65',
  answerable: 'unknown',
  answerable_reason: 'gateway_unreachable',
  source_ref: { table: 'ai_chat_sessions', row_id: 65 }
}

/** 已过期的手动审批：bucket='expired'，不进牌堆 */
export const approveExpiredDto: DecisionItemDto = {
  ...approveChatDto,
  id: 'chat:66',
  bucket: 'expired',
  answerable: 'no',
  answerable_reason: 'approval_expired',
  source_ref: { table: 'ai_chat_sessions', row_id: 66 }
}

/** 落在已有事项上的助手建议，分诊来自邮件，推荐「我来做」 */
export const startTaskDto: DecisionItemDto = {
  id: 'suggestion:21',
  kind: 'start',
  bucket: 'waiting',
  urgency: 'info',
  waiting_since_ms: T0 - 1_800_000,
  answerable: 'yes',
  answerable_reason: null,
  matter: MATTER,
  basis: { ...BASIS, anchored_matter_version: null },
  answer_via: {
    ...viaNone('matter_suggestion'),
    matter_public_id: 'MAT-0012',
    suggestion_id: 21
  },
  source_ref: { table: 'matter_suggestion', row_id: 21 },
  review: null,
  reminder: null,
  answer: null,
  approve: null,
  start: {
    suggestion_id: 21,
    suggestion_kind: 'task',
    title: '确认交换机到货时间',
    why: '供应商来信说下周二到货，和施工排期冲突',
    next_step: '回信问能否提前到周一',
    new_matter_title: null,
    found_by: 'triage',
    urgency: 'today',
    proposed_owner: 'me',
    source_kind: 'email',
    source_resource: { provider: 'mailagent', kind: 'email', external_key: 'email:901' },
    intake_count: 1,
    later_until_ms: null,
    created_at_ms: T0 - 1_800_000,
    organize_items: []
  },
  close: null,
  send: null
}

/** 要新建事项的助手建议，来自 Teams，推荐「交给助手」 */
export const startMatterDto: DecisionItemDto = {
  ...startTaskDto,
  id: 'suggestion:22',
  matter: null,
  basis: { ...startTaskDto.basis, matter_version: null },
  answer_via: { ...viaNone('matter_suggestion'), suggestion_id: 22 },
  source_ref: { table: 'matter_suggestion', row_id: 22 },
  start: {
    ...startTaskDto.start!,
    suggestion_id: 22,
    suggestion_kind: 'matter',
    title: '整理年会场地报价',
    new_matter_title: '年会筹备',
    next_step: null,
    proposed_owner: 'agent',
    source_kind: 'teams',
    source_resource: null
  }
}

/** 把收集箱里同一主题的任务归成一个事项的提议 */
export const organizeDto: DecisionItemDto = {
  ...startTaskDto,
  id: 'suggestion:23',
  matter: { ...MATTER, public_id: 'MAT-0001', title: 'Inbox', builtin: 'inbox' },
  answer_via: {
    ...viaNone('matter_suggestion'),
    matter_public_id: 'MAT-0001',
    suggestion_id: 23
  },
  source_ref: { table: 'matter_suggestion', row_id: 23 },
  start: {
    ...startTaskDto.start!,
    suggestion_id: 23,
    suggestion_kind: 'organize',
    title: '把「客户培训」的任务归成一个事项',
    why: null,
    next_step: null,
    new_matter_title: '客户培训',
    source_resource: null,
    intake_count: 0,
    organize_items: ['预订场地', '确认讲师', '发培训通知', '准备签到表'].map((item_title, i) => ({
      item_id: 31 + i,
      item_title
    }))
  }
}

/** 确认关闭卡：一件事项里四条看过结果、之后没动静的行动项（阶段 6 契约 3.3） */
export const closeDto: DecisionItemDto = {
  id: 'closure:MAT-0012:58',
  kind: 'close',
  bucket: 'waiting',
  urgency: 'info',
  waiting_since_ms: T0 - 7_200_000,
  answerable: 'yes',
  answerable_reason: null,
  matter: MATTER,
  basis: {
    matter_version: 7,
    anchored_matter_version: null,
    source_updated_at_ms: T0 - 90_000_000,
    attempt: null
  },
  answer_via: { ...viaNone('matter_item_closure'), matter_public_id: 'MAT-0012' },
  source_ref: { table: 'matter_item_dispatch', row_id: 58 },
  review: null,
  reminder: null,
  answer: null,
  approve: null,
  start: null,
  close: {
    items: [
      { item_id: 31, item_title: '核对交换机型号', dispatch_id: 52, seen_at_ms: T0 - 95_000_000 },
      { item_id: 34, item_title: '整理施工排期', dispatch_id: 55, seen_at_ms: T0 - 93_000_000 },
      { item_id: 36, item_title: '汇总门店联系人', dispatch_id: 57, seen_at_ms: T0 - 91_000_000 },
      { item_id: 39, item_title: '确认机柜尺寸', dispatch_id: 58, seen_at_ms: T0 - 90_000_000 }
    ]
  },
  send: null
}

/** 助手写好的回信：回一封邮件，还没发过 */
export const sendDto: DecisionItemDto = {
  id: 'item_draft:6',
  kind: 'send',
  bucket: 'waiting',
  urgency: 'info',
  waiting_since_ms: T0 - 1_800_000,
  answerable: 'yes',
  answerable_reason: null,
  matter: MATTER,
  basis: {
    matter_version: 7,
    anchored_matter_version: null,
    source_updated_at_ms: T0 - 1_800_000,
    attempt: null
  },
  answer_via: { ...viaNone('matter_item_draft'), matter_public_id: 'MAT-0012', draft_id: 6 },
  source_ref: { table: 'matter_item_draft', row_id: 6 },
  review: null,
  reminder: null,
  answer: null,
  approve: null,
  start: null,
  close: null,
  send: {
    draft_id: 6,
    item_id: 31,
    item_title: '回复交换机到货时间',
    channel: 'email',
    to: ['林若溪'],
    cc: ['苏蔓'],
    subject: 'Re: 交换机到货时间',
    conversation_name: null,
    body: '若溪你好：\n\n交换机周四上午到货，下午可以安排上架。\n\n谢谢',
    attachments: [],
    source_ref: 'email:<a@example.com>',
    source_sender: '林若溪',
    source_excerpt: '交换机什么时候能到？',
    error_code: null,
    error_message: null
  }
}

export const ALL_DTOS: readonly DecisionItemDto[] = [
  reviewDto,
  reminderDto,
  answerDto,
  approveRunDto,
  approveChatDto,
  approveGoneDto,
  approveUnknownDto,
  approveExpiredDto,
  closeDto,
  sendDto
]

export function listData(
  items: readonly DecisionItemDto[],
  sources: DecisionListData['sources'] = [
    { source: 'proposal', status: 'ok', error_code: null, truncated: false },
    { source: 'attention', status: 'ok', error_code: null, truncated: false },
    { source: 'dispatch', status: 'ok', error_code: null, truncated: false },
    { source: 'agent_run', status: 'ok', error_code: null, truncated: false },
    { source: 'chat_session', status: 'ok', error_code: null, truncated: false },
    { source: 'suggestion', status: 'ok', error_code: null, truncated: false },
    { source: 'closure', status: 'ok', error_code: null, truncated: false },
    { source: 'item_draft', status: 'ok', error_code: null, truncated: false }
  ]
): DecisionListData {
  return {
    has_more: false,
    next_cursor: null,
    total: items.length,
    items: [...items],
    sources,
    gateway: 'reachable',
    generated_at_ms: T0
  }
}
