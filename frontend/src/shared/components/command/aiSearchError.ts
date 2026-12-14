// ⌘K 与 /search 共用的 AI 检索失败词表（palette.ai.*），附带能给的下一步。

import type { TFunction } from 'i18next'

/** settings = 还没设置模型，去设置；retry = 临时失败，可以再跑一次；null = 换个说法才有用。 */
export type AiSearchErrorAction = 'settings' | 'retry' | null

export interface AiSearchError {
  text: string
  action: AiSearchErrorAction
}

export function describeAiSearchError(code: string, t: TFunction): AiSearchError {
  switch (code) {
    case 'E_NO_LLM_KEY':
      return { text: t('palette.ai.errNoKey'), action: 'settings' }
    case 'E_EMPTY':
    case 'E_NO_OUTPUT':
      return { text: t('palette.ai.errEmpty'), action: null }
    case 'E_UNSUPPORTED':
      return { text: t('palette.ai.errUnsupported'), action: null }
    case 'E_TIMEOUT':
      return { text: t('palette.ai.errTimeout'), action: 'retry' }
    case 'E_QUOTA':
      return { text: t('palette.ai.errQuota'), action: 'retry' }
    case 'E_AGENT':
    case 'E_BACKEND_CRASH':
    case 'E_UPSTREAM':
    case 'E_COST_BUDGET':
    case 'E_MAX_ITER':
      return { text: t('palette.ai.errAgent'), action: 'retry' }
    default:
      return { text: t('palette.ai.errGeneric'), action: 'retry' }
  }
}

/** catch 到的错误对象上的 code（没有就是空串，落到通用说法）。 */
export function aiSearchErrorCode(err: unknown): string {
  return err instanceof Error ? ((err as Error & { code?: string }).code ?? '') : ''
}
