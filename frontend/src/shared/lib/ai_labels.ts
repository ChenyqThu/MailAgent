// LLM-emitted Chinese `action_type` → DESIGN.md-compliant English short-code
// chip label. Sprint 2 EmailRow renders the chip at `text-micro` (11px mono),
// which §16.6 reserves for ASCII. The semantic value behind the chip is the
// Chinese label (it's a Notion DB select enum) — for the full word the user
// can hover or look in the AIFieldsBlock cell where text-aux is fine.
//
// Production-observed values (`labels_json.action_type` distinct):
//   仅供参考 / 需要回复 / 需要会议 / 需要决策 / 需要Review
// Prompt-declared but unobserved:
//   需要跟进 / 等待响应 / 已完结
//
// Falls back to '?' for unknown values rather than throwing — the chip
// stays visually stable when the LLM prompt evolves and produces a new enum
// value we haven't mapped yet. NOTES.md tracks the mapping coverage.

import type { TFunction } from 'i18next'

/** 枚举值（Notion select 的中文原文）→ email.json `actionType.*` 的键。 */
const ACTION_TYPE_KEY: Record<string, string> = {
  需要回复: 'reply',
  需要决策: 'decide',
  '需要 Review': 'review',
  需要Review: 'review',
  需要会议: 'meeting',
  需要跟进: 'followUp',
  等待响应: 'waiting',
  仅供参考: 'fyi',
  已完结: 'done'
}

/** 「处理方式」的界面文字，跟随界面语言；没登记的值原样显示。只用于显示，存储和筛选仍用原值。 */
export function actionTypeLabel(value: string | null | undefined, t: TFunction): string | null {
  const raw = actionLabelChinese(value)
  if (raw === null) return null
  const key = Object.hasOwn(ACTION_TYPE_KEY, raw) ? ACTION_TYPE_KEY[raw] : undefined
  return key === undefined ? raw : t(`actionType.${key}`)
}

/** 内置的 7 个类别（存储值是带 emoji 的中文）→ email.json `list.category.*` 的键。 */
const CATEGORY_KEY: Record<string, string> = {
  '💼 产品管理': 'product',
  '🤝 会议通知': 'meeting',
  '🛠️ 技术讨论': 'tech',
  '👥 团队协作': 'team',
  '📊 项目管理': 'project',
  '🔔 系统通知': 'system',
  '🌐 外部沟通': 'external'
}

/** 「类别」的界面文字，跟随界面语言；自定义类别原样显示。只用于显示，存储和筛选仍用原值。 */
export function categoryLabel(value: string, t: TFunction): string {
  const key = Object.hasOwn(CATEGORY_KEY, value) ? CATEGORY_KEY[value] : undefined
  return key === undefined ? value : t(`list.category.${key}`)
}

/** 报告和 Notion 里存的优先级（如「🔴 紧急」，见 src/llm_agent/schema.py PRIORITY_ENUM）→
 *  email.json `list.priority.*` 的键。按去掉 emoji 后的中文词认，老数据里的「紧迫」也算较急。 */
const REPORT_PRIORITY_KEY: Record<string, string> = {
  紧急: 'critical',
  较急: 'urgent',
  紧迫: 'urgent',
  重要: 'important',
  一般: 'normal',
  低: 'low'
}

/** 报告里邮件优先级的界面文字，跟随界面语言、不带 emoji（颜色另由 tone 表达）；没收录的原样显示。 */
export function reportPriorityLabel(value: string, t: TFunction): string {
  const word = value.replace(/[^\p{Script=Han}]/gu, '')
  const key = Object.hasOwn(REPORT_PRIORITY_KEY, word) ? REPORT_PRIORITY_KEY[word] : undefined
  return key === undefined ? value : t(`list.priority.${key}`)
}

/** 分类结果里的建议操作（src/llm_agent/schema.py MAIL_ACTIONS_ENUM，如「✅ Marked as Read」）→
 *  agents.json `agents.mailAction.*` 的键。按去掉 emoji 后的英文认。 */
const MAIL_ACTION_KEY: Record<string, string> = {
  'marked as read': 'markRead',
  starred: 'star',
  'moved to folder': 'moveToFolder',
  tagged: 'tag',
  archived: 'archive',
  flagged: 'flag',
  replied: 'reply',
  forwarded: 'forward'
}

/** 建议操作的界面文字，跟随界面语言、不带 emoji；没收录的原样显示。 */
export function mailActionLabel(value: string, t: TFunction): string {
  const words = value
    .replace(/[^A-Za-z ]/g, '')
    .trim()
    .toLowerCase()
  const key = Object.hasOwn(MAIL_ACTION_KEY, words) ? MAIL_ACTION_KEY[words] : undefined
  return key === undefined ? value : t(`agents.mailAction.${key}`)
}

/** 报告里邮件条目的徽章：新报告给键（badge_keys），老报告只有中文（badges）。 */
const REPORT_BADGE_KEY: Record<string, string> = {
  replied: 'replied',
  flagged: 'flagged',
  pinned: 'pinned',
  已回复: 'replied',
  已标旗: 'flagged',
  置顶: 'pinned'
}

/** 报告徽章的界面文字（agents.json `agents.block.badge.*`），跟随界面语言；没收录的原样显示。 */
export function reportBadgeLabel(key: string, t: TFunction): string {
  const badge = Object.hasOwn(REPORT_BADGE_KEY, key) ? REPORT_BADGE_KEY[key] : undefined
  return badge === undefined ? key : t(`agents.block.badge.${badge}`)
}

const ACTION_LABEL_MAP: Record<string, string> = {
  需要回复: 'REPLY',
  需要决策: 'DECIDE',
  '需要 Review': 'REVIEW',
  需要Review: 'REVIEW',
  需要会议: 'MEETING',
  需要跟进: 'FOLLOWUP',
  等待响应: 'WAITING',
  仅供参考: 'FYI',
  已完结: 'DONE'
}

export function mapActionLabel(zh: string | null | undefined): string | null {
  if (!zh) return null
  const cleaned = zh.trim()
  if (cleaned.length === 0) return null
  return ACTION_LABEL_MAP[cleaned] ?? '?'
}

/** Returns the full Chinese label suitable for AIFieldsBlock / tooltip rendering. */
export function actionLabelChinese(zh: string | null | undefined): string | null {
  if (!zh) return null
  const cleaned = zh.trim()
  return cleaned.length > 0 ? cleaned : null
}
