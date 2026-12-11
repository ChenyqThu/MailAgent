import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'

import {
  LLM_PROVIDER_HIDE_SCOPE,
  LLM_SECRET_CLEAR_SCOPE,
  deleteLlmProvider,
  isLocalNoKeyProvider,
  llmSecretClearId,
  providerUsage,
  updateLlmProvider,
  withPendingClears,
  type LlmProviderSummary,
  type LlmSecretField
} from '@shared/hooks/useLlmProviders'
import { patchCache, useOptimisticMutation } from '@shared/hooks/useOptimisticMutation'
import { deferCommit, offerUndo } from '@shared/lib/deferredCommit'
import { inOrder } from '@shared/lib/inOrder'
import { ignoreNotFound } from '@shared/lib/ipcErrors'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { useEnvStore } from '@shared/state/env'

/** 正在用某个服务商的功能，拼成一句里能用的列表；没有功能在用时返回 null。 */
export function useProviderUsage(): (providerId: string) => string | null {
  const { t, i18n } = useTranslation()
  const envValues = useEnvStore((s) =>
    s.state.status === 'ready' ? s.state.snapshot.values : null
  )
  // 配置还没读到时不下结论：没设过的功能位算在 default 服务商头上，空配置会误报。
  const usage = envValues ? providerUsage(envValues) : new Map<string, string[]>()
  return (providerId) => {
    const labelKeys = usage.get(providerId)
    if (!labelKeys) return null
    return new Intl.ListFormat(i18n.language, { type: 'conjunction' }).format(
      labelKeys.map((key) => t(key))
    )
  }
}

type ProviderSwitch = 'enabled' | 'privacyMaskEnabled'

export interface ProviderActions {
  toggle: (provider: LlmProviderSummary, field: ProviderSwitch, on: boolean) => void
  /** 从别处替服务商打开脱敏：开关不在眼前，所以成功后提示并给撤销。 */
  enablePrivacyMask: (provider: LlmProviderSummary) => void
  remove: (provider: LlmProviderSummary) => void
  clearSecret: (provider: LlmProviderSummary, field: LlmSecretField) => void
}

/** 列表行和配置弹窗共用的服务商操作：开关立刻生效，删除和清除密钥在撤销窗口结束后才提交。 */
export function useProviderActions(): ProviderActions {
  const { t } = useTranslation()
  const qc = useQueryClient()
  const usageOf = useProviderUsage()

  const refreshModels = (): Promise<void> =>
    qc.invalidateQueries({ queryKey: qk.chat.config('enabledModels') })
  const refresh = async (): Promise<void> => {
    await qc.invalidateQueries({ queryKey: qk.llm.providers() })
    await refreshModels()
  }

  const writeSwitch = (
    id: string,
    field: ProviderSwitch,
    on: boolean
  ): Promise<LlmProviderSummary> =>
    inOrder(`llm-provider:${id}:${field}`, () => updateLlmProvider(id, { [field]: on }))

  const toggle = useOptimisticMutation({
    mutationFn: ({
      provider,
      field,
      on
    }: {
      provider: LlmProviderSummary
      field: ProviderSwitch
      on: boolean
      announce?: boolean
    }) => writeSwitch(provider.id, field, on),
    optimistic: ({ provider, field, on }) => [
      patchCache<{ providers: LlmProviderSummary[] }>(
        qk.llm.providers(),
        (current) => ({
          ...current,
          providers: current.providers.map((p) =>
            p.id === provider.id ? { ...p, [field]: on } : p
          )
        }),
        { exact: true }
      )
    ],
    errorTitle: ({ provider }) =>
      t('settings.toggleFailed', { name: provider.displayName || provider.id }),
    onSuccess: (_data, { provider, field, on, announce }, { undo }) => {
      if (announce) {
        offerUndo({
          title: t('settings.privacyMask.enabledFor', {
            name: provider.displayName || provider.id
          }),
          undo: () => undo(() => writeSwitch(provider.id, field, !on))
        })
      }
      if (field !== 'enabled') return
      void refreshModels()
      const features = on ? null : usageOf(provider.id)
      if (!features) return
      offerUndo({
        title: t('settings.providers.disabled', { name: provider.displayName || provider.id }),
        detail: t('settings.providers.disabledInUse', { features }),
        undo: () => undo(() => writeSwitch(provider.id, 'enabled', true)),
        onUndone: () => void refreshModels()
      })
    }
  })

  function remove(provider: LlmProviderSummary): void {
    const name = provider.displayName || provider.id
    const features = usageOf(provider.id)
    const keys = provider.keyCount ?? (provider.hasKey ? 1 : 0)
    const models = provider.totalModelCount ?? 0
    const detail = [
      features && t('settings.providers.deleteInUse', { features }),
      (keys > 0 || models > 0) && t('settings.providers.deletedWith', { keys, models })
    ]
      .filter(Boolean)
      .join(' ')
    deferCommit({
      title: t('settings.providers.deleted', { name }),
      detail: detail || undefined,
      hide: { scope: LLM_PROVIDER_HIDE_SCOPE, ids: [provider.id] },
      commit: async () => {
        await ignoreNotFound(deleteLlmProvider(provider.id))
        await refresh()
      },
      onError: (error) =>
        toastFailure({ title: t('settings.providers.deleteFailed', { name }), error, t })
    })
  }

  function clearSecret(provider: LlmProviderSummary, field: LlmSecretField): void {
    const name = provider.displayName || provider.id
    const hideId = llmSecretClearId(provider.id, field)
    const isHeader = field !== 'apiKey' && field !== 'extraApiKeys'
    const features =
      !isHeader &&
      provider.enabled &&
      !isLocalNoKeyProvider(provider.id) &&
      withPendingClears(provider, new Set([hideId])).keyCount === 0
        ? usageOf(provider.id)
        : null

    const { title, failedTitle, body } =
      field === 'apiKey'
        ? {
            title: t('settings.providers.apiKey.cleared', { name }),
            failedTitle: t('settings.providers.apiKey.clearFailed', { name }),
            body: { apiKey: null }
          }
        : field === 'extraApiKeys'
          ? {
              title: t('settings.providers.keyPool.cleared', {
                count: provider.extraKeyLast4s?.length ?? 0
              }),
              failedTitle: t('settings.providers.keyPool.clearFailed'),
              body: { extraApiKeys: [] }
            }
          : {
              title: t('settings.providers.headers.deleted', {
                name: field.slice('header:'.length)
              }),
              failedTitle: t('settings.providers.headers.deleteFailed', {
                name: field.slice('header:'.length)
              }),
              body: { headerPatch: { [field.slice('header:'.length)]: null } }
            }

    deferCommit({
      title,
      detail: features ? t('settings.providers.clearKeyInUse', { features, name }) : undefined,
      hide: { scope: LLM_SECRET_CLEAR_SCOPE, ids: [hideId] },
      commit: async () => {
        await ignoreNotFound(updateLlmProvider(provider.id, body))
        await refresh()
      },
      onError: (error) => toastFailure({ title: failedTitle, error, t })
    })
  }

  return {
    toggle: (provider, field, on) => toggle.mutate({ provider, field, on }),
    enablePrivacyMask: (provider) =>
      toggle.mutate({ provider, field: 'privacyMaskEnabled', on: true, announce: true }),
    remove,
    clearSecret
  }
}
