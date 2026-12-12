import type { TFunction } from 'i18next'

/** 后端给的不可用原因 / 最近错误是英文原文或代号，这里换成给人看的说法；原文只进「复制详情」。 */
export function skillProblemText(kind: 'unavailable' | 'lastError', raw: string, t: TFunction): string {
  if (kind === 'unavailable') {
    return raw.startsWith('MCP connector not configured')
      ? t('settings.skills.problem.mcpNotConfigured')
      : t('settings.skills.problem.unavailableUnknown')
  }
  const tampered = /^tampered:(.+)$/.exec(raw)
  return tampered
    ? t('settings.skills.problem.tampered', { path: tampered[1] })
    : t('settings.skills.problem.lastErrorUnknown')
}
