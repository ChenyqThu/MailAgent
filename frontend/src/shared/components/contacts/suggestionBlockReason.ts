// 被守卫拦下的治理建议：错误码换成一句人话（建议卡和采纳失败提示共用）。

/** 拦下原因的错误码（`E_FIELD_LOCKED: …` 冒号前那段）换成一句人话；认不出的码也不原样露出。 */
const BLOCK_CODE_KEY: Record<string, string> = {
  E_FIELD_LOCKED: 'contacts.suggestion.blockCode.fieldLocked',
  E_MANAGER_CYCLE: 'contacts.suggestion.blockCode.managerCycle',
  E_MANAGER_SELF: 'contacts.suggestion.blockCode.managerSelf',
  E_PRIMARY_EMAIL_CANNOT_BE_FORMER: 'contacts.suggestion.blockCode.primaryFormer',
  E_CONTACT_NOT_FOUND: 'contacts.suggestion.blockCode.contactGone',
  E_NOT_FOUND: 'contacts.suggestion.blockCode.contactGone',
  E_CONTACT_MERGED: 'contacts.suggestion.blockCode.contactGone',
  E_CONTACT_EMAIL_NOT_FOUND: 'contacts.suggestion.blockCode.emailGone'
}

const UNRECOVERABLE_CODES = new Set([
  'E_CONTACT_NOT_FOUND',
  'E_NOT_FOUND',
  'E_CONTACT_MERGED'
])

export function blockReasonKey(reason: string): string {
  const code = reason.split(':', 1)[0]!.trim()
  return BLOCK_CODE_KEY[code] ?? 'contacts.suggestion.blockCode.other'
}

export function isUnrecoverableBlockReason(reason: string | null | undefined): boolean {
  if (!reason) return false
  const code = reason.split(':', 1)[0]!.trim()
  return UNRECOVERABLE_CODES.has(code)
}
