// 写 .env 的共用收尾：成功登记「需要重启」，失败变成可以 catch 的错误，再翻成给人看的说法。

import type { TFunction } from 'i18next'

import type { EnvSetResult } from '@shared/api/types'
import { asWriteError } from '@shared/lib/ipcErrors'
import { useRestartStore } from '@shared/state/restart'

const ENV_ERROR_CODES: ReadonlySet<string> = new Set(['E_WRITE', 'E_INVALID_KEY', 'E_NOT_FOUND'])

/** 还没提交的密钥清除用的范围，条目是 .env 键名。绕开 SecretInput 写同一个密钥之前，先
 *  `commitDeferredFor(SECRET_CLEAR_SCOPE, 键名)`，不然到期的清除会把新写的一起清掉。 */
export const SECRET_CLEAR_SCOPE = 'env-secret'

/** 包住 `applyEnvPatch` 的结果：没写成就抛错（带 `code`）。`hotReload` = 改完不用重启。 */
export function settleEnvWrite(
  result: EnvSetResult,
  { hotReload = false }: { hotReload?: boolean } = {}
): void {
  if (!result.ok) throw Object.assign(new Error(result.error.message), { code: result.error.code })
  if (!hotReload) useRestartStore.getState().markRestartRequired(result.changedKeys)
}

/** 传给 `toastFailure` 的 `detail`。不是写 .env 的错误时返回 undefined，用通用说法。 */
export function envErrorDetail(error: unknown, t: TFunction): string | undefined {
  const { code } = asWriteError(error)
  return code !== undefined && ENV_ERROR_CODES.has(code)
    ? t(`settings.envField.errors.${code}`)
    : undefined
}
