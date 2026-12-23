// 恢复出来的待批准面板里，各参数显示什么名字。

import type { TFunction } from 'i18next'

import { formatDate } from '@shared/format'
import { enumLabel } from '@shared/lib/enumLabel'

const FIELD_KEYS: Readonly<Record<string, string>> = {
  to: 'to',
  cc: 'cc',
  bcc: 'bcc',
  subject: 'subject',
  body_markdown: 'body',
  body: 'body',
  content: 'content',
  text: 'content',
  opening_text: 'content',
  title: 'title',
  name: 'name',
  skill_name: 'skill',
  internal_id: 'email',
  draft_internal_id: 'draft',
  prompt: 'prompt',
  instructions: 'prompt',
  goal: 'goal',
  query: 'query',
  url: 'url',
  argv: 'command',
  cwd: 'cwd',
  path: 'path',
  source_url: 'sourceUrl',
  local_path: 'path',
  doc_name: 'document',
  target_hash: 'version',
  expected_hash: 'version',
  file_id: 'file',
  change_note: 'changeNote',
  agent_id: 'agent',
  enabled: 'enabled',
  reason: 'reason',
  status: 'status',
  priority: 'priority',
  due_at: 'dueAt',
  allowed_apps: 'allowedApps',
  allowed_domains: 'allowedSites',
  stop_before_submit: 'stopBeforeSubmit',
  detail: 'detail',
  background: 'background',
  mode: 'mode',
  operation: 'operation',
  public_id: 'matter',
  contact_id: 'contact',
  manager_contact_id: 'manager',
  summary: 'summary',
  description: 'description',
  kind: 'kind',
  type: 'type',
  item: 'item',
  progress: 'progress',
  resource: 'resource',
  stakeholder: 'stakeholder',
  patch: 'patch',
  changes: 'patch',
  item_id: 'itemId',
  item_ids: 'itemId',
  progress_id: 'progressId',
  resource_id: 'resourceId',
  stakeholder_id: 'stakeholderId',
  target_public_id: 'targetMatter',
  happened_at: 'happenedAt',
  refs: 'refs',
  checklist: 'checklist',
  t: 'content',
  done: 'done',
  pinned: 'pinned',
  confirmed: 'confirmed',
  canonical_url: 'url',
  relation_type: 'relation',
  tier: 'tier',
  trigger: 'trigger',
  trigger_id: 'triggerId',
  actions: 'actions',
  model: 'model',
  timezone: 'timezone'
}

/** 只用来防重复提交、核对版本，对执行结果没有影响；完整内容仍在「查看原始参数」里。 */
export const INTERNAL_FIELDS = new Set(['idempotency_key', 'expected_version'])

/** 取值是固定几个英文词的参数，去哪里找说法；没收录的取值原样显示。 */
const VALUE_LABELS: Readonly<Record<string, string>> = {
  operation: 'chat.approvalOperation',
  mode: 'chat.execApprovalCard.mode'
}

/** 参数名的可读说法；事项自己的字段沿用事项页的叫法，都没有时用原名，把下划线换成空格。 */
export function approvalFieldLabel(name: string, t: TFunction): string {
  const key = FIELD_KEYS[name]
  if (key) return t(`chat.approvalField.${key}`)
  const matterField = enumLabel(t, 'matters.eventField', name, { onUnknown: 'raw' })
  return matterField.known ? matterField.text : name.replace(/_/g, ' ')
}

/** `*_at` 参数是毫秒时间戳，原样显示看不出是哪天。外部工具可能用秒：数字太小就不换算，免得写错日期。 */
function numberText(name: string, value: number, locale: string): string | number {
  const at = new Date(value)
  return name.endsWith('_at') && value >= 1e11 && !Number.isNaN(at.getTime())
    ? formatDate(at.toISOString(), locale)
    : value
}

/** 一个参数的值写成人看的文字。 */
export function approvalValueText(
  name: string,
  value: unknown,
  t: TFunction,
  locale: string
): string {
  // 空值往往就是「清掉这一项」（例如解除上级），照样要列出来。
  if (value === null) return t('chat.approvalField.empty')
  if (typeof value === 'number') return String(numberText(name, value, locale))
  if (typeof value === 'string') {
    if (value.trim() === '') return t('chat.approvalField.empty')
    const labels = VALUE_LABELS[name]
    return labels ? enumLabel(t, labels, value, { onUnknown: 'raw' }).text : value
  }
  if (typeof value === 'boolean') return t(`chat.approvalField.${value ? 'yes' : 'no'}`)
  if (Array.isArray(value) && value.every((item) => typeof item === 'string')) {
    if (value.length === 0) return t('chat.approvalField.empty')
    // 命令里带空格的参数加引号，才看得出是一个参数还是几个。
    return name === 'argv'
      ? value.map((arg) => (/^[^\s"']+$/.test(arg) ? arg : JSON.stringify(arg))).join(' ')
      : value.join(', ')
  }
  // 一组对象每个一行，嵌套的对象也写成「字段名：值」。
  if (Array.isArray(value)) {
    return value.length === 0
      ? t('chat.approvalField.empty')
      : value.map((item) => approvalValueText(name, item, t, locale)).join('\n')
  }
  if (typeof value !== 'object') return String(value)
  return Object.entries(value)
    .map(([key, item]) =>
      t('common.labelValue', {
        label: approvalFieldLabel(key, t),
        value: approvalValueText(key, item, t, locale)
      })
    )
    .join(' · ')
}

/** 这几项留空不是「没有」：执行时会沿用原邮件或草稿里现有的值（见 ai-gateway/tools/write.ts）。 */
const INHERITED_WHEN_EMPTY: Readonly<Record<string, readonly string[]>> = {
  email_draft_reply: ['to', 'cc'],
  email_draft_update: ['to', 'cc', 'body_markdown']
}

export function inheritsWhenEmpty(toolName: string, name: string, value: unknown): boolean {
  const blank =
    typeof value === 'string' ? value.trim() === '' : Array.isArray(value) && !value.length
  return blank && INHERITED_WHEN_EMPTY[toolName]?.includes(name) === true
}

/** 改过这些字段之后，服务端按原参数查到的事实（收件人、主题、时间）还准不准。只有正文不影响它。 */
export function factHoldsAfter(edits: Record<string, unknown>): boolean {
  return Object.keys(edits).every((name) => name === 'body_markdown')
}
