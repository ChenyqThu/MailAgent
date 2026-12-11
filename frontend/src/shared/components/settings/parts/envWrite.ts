// 写 .env 的共用收尾：成功登记「需要重启」，失败变成可以 catch 的错误，再翻成给人看的说法。
// 同时存在系统钥匙串里的密钥，保存和清除也在这里。

import type { QueryClient } from '@tanstack/react-query'
import type { TFunction } from 'i18next'

import type { EnvSetResult, MailApi, SecretSlot, SecretsStatus } from '@shared/api/types'
import { asWriteError } from '@shared/lib/ipcErrors'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { applyEnvPatch, useEnvStore } from '@shared/state/env'
import { useRestartStore } from '@shared/state/restart'

const ENV_ERROR_CODES: ReadonlySet<string> = new Set([
  'E_WRITE',
  'E_INVALID_KEY',
  'E_NOT_FOUND',
  'E_SECRET_LEFT_IN_ENV',
  'E_SECRET_LEFT_IN_KEYCHAIN',
  'E_SECRET_LEFT_IN_BOTH'
])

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

/** 一把同时存在 .env 和系统钥匙串里的密钥。 */
export interface StoredSecret {
  envKey: 'LLM_API_KEY' | 'LLM_TRANSLATE_API_KEY' | 'MAILAGENT_CLI_API_KEY'
  slot: SecretSlot
}

/** 先写 .env：没写成就抛错，什么都没变；写成而钥匙串没写成，各处用的也已经是新值，只提示。 */
export async function saveStoredSecret(
  api: Pick<MailApi, 'settings'>,
  qc: QueryClient,
  { envKey, slot }: StoredSecret,
  value: string,
  label: string,
  t: TFunction
): Promise<void> {
  settleEnvWrite(await applyEnvPatch({ [envKey]: value }))
  try {
    await api.settings.setSecret(slot, value)
  } catch (error) {
    toastFailure({
      title: t('settings.envField.keychainFailed', { label }),
      error,
      t,
      detail: t('settings.envField.keychainFailedHint')
    })
  }
  void qc.invalidateQueries({ queryKey: qk.settings.secretsStatus() })
}

/** 两处一起清，只发一个请求：关窗时来不及发第二个。没清干净就抛错，`envErrorDetail` 会说明密钥
 *  还留在哪一处。 */
export async function clearStoredSecret(
  api: Pick<MailApi, 'settings'>,
  qc: QueryClient,
  { envKey, slot }: StoredSecret
): Promise<void> {
  const { env, keychain } = await api.settings.clearSecret(slot)
  if (env.ok) {
    useEnvStore.getState().unsetLocal(envKey)
    settleEnvWrite(env)
  }
  const cleared = env.ok && keychain.ok
  qc.setQueryData<SecretsStatus>(
    qk.settings.secretsStatus(),
    (current) => current && { ...current, [slot]: !cleared }
  )
  if (cleared) return
  const raw = [!env.ok && env.error.message, !keychain.ok && keychain.message]
  throw Object.assign(new Error(raw.filter(Boolean).join('\n')), {
    code: env.ok
      ? 'E_SECRET_LEFT_IN_KEYCHAIN'
      : keychain.ok
        ? 'E_SECRET_LEFT_IN_ENV'
        : 'E_SECRET_LEFT_IN_BOTH'
  })
}
