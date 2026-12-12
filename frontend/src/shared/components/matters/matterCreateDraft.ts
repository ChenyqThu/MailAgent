// 新建事项弹窗里没提交的内容，只在本次运行里保留，不落盘。弹窗关掉、离开事项页都不丢；创建成功
// 或点「清空草稿」才删。

import type {
  MatterCreateDraftResource,
  MatterCreateDraftStakeholder,
  MatterLinkScope,
  MatterPriority,
  MatterTagColor,
  MatterTagShape
} from '@shared/api/types/matter'

/** 「调研并预填」给出的结果。 */
export interface MatterCreateResearch {
  summary: {
    threadEmailCount: number
    relatedEmailCount: number
    notionStatus: 'disabled' | 'searched' | 'failed'
    warningCount: number
  }
  resources: MatterCreateDraftResource[]
  stakeholders: MatterCreateDraftStakeholder[]
}

/** 弹窗里新建、选了非默认样式的标签。 */
export type MatterCreateTagStyles = Record<string, { color: MatterTagColor; shape: MatterTagShape }>

export interface MatterCreateFields {
  title: string
  matterType: string
  customMatterType: string
  priority: MatterPriority
  tags: string[]
  tagStyles: MatterCreateTagStyles
  background: string
  goal: string
  linkScope: MatterLinkScope
  research: MatterCreateResearch | null
}

// 存 JSON：判断「和刚打开时一样，不算草稿」要逐字段比较。
const drafts = new Map<string, string>()

/** 每封来源邮件、每个带入的搜索词各存一份，其余共用一份。 */
export function matterCreateDraftKey(
  sourceInternalId: number | undefined,
  prefilledTitle: string | undefined
): string {
  if (sourceInternalId !== undefined) return `email:${sourceInternalId}`
  return prefilledTitle ? `title:${prefilledTitle}` : 'blank'
}

export function readMatterCreateDraft(key: string): MatterCreateFields | null {
  const saved = drafts.get(key)
  return saved === undefined ? null : (JSON.parse(saved) as MatterCreateFields)
}

export function writeMatterCreateDraft(key: string, snapshot: string): void {
  drafts.set(key, snapshot)
}

export function clearMatterCreateDraft(key: string): void {
  drafts.delete(key)
}

/** 测试用复位。 */
export function resetMatterCreateDrafts(): void {
  drafts.clear()
}
