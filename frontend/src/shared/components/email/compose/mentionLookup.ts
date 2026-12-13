// 查联系人失败时返回的那个空数组：@ 提及菜单据此区分「查不到」和「没有匹配」。

import type { ContactSuggestion } from '@shared/api/types'

const failedLookups = new WeakSet<readonly ContactSuggestion[]>()

export function markFailedMentionLookup(items: readonly ContactSuggestion[]): void {
  failedLookups.add(items)
}

export function isFailedMentionLookup(items: readonly ContactSuggestion[]): boolean {
  return failedLookups.has(items)
}
