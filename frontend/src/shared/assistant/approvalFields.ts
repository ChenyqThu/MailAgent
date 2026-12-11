// 恢复出来的待批准面板里，各参数显示什么名字。

import type { TFunction } from 'i18next'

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
  manager_contact_id: 'manager'
}

/** 只用来防重复提交、核对版本，对执行结果没有影响；完整内容仍在「查看原始参数」里。 */
export const INTERNAL_FIELDS = new Set(['idempotency_key', 'expected_version'])

/** 参数名的可读说法；没有对应说法时用原名，把下划线换成空格。 */
export function approvalFieldLabel(name: string, t: TFunction): string {
  const key = FIELD_KEYS[name]
  return key ? t(`chat.approvalField.${key}`) : name.replace(/_/g, ' ')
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
