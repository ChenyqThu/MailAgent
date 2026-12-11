// 「添加自定义 MCP」和自建预设两张表单共用：地址校验、保存后的首次同步。

import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'
import type { TFunction } from 'i18next'

import type { ConnectorSyncResult } from '@shared/api/types'
import { useMailApi } from '@shared/hooks/useMailApi'
import { qk } from '@shared/lib/queryKeys'
import { toastSuccess } from '@shared/state/toast'

import { countOf, toastConnectorFailure, withoutSecrets } from './consoleShared'

/** 和后端同一条规则：远端只收 https，http 只给本机。 */
export function endpointError(raw: string, t: TFunction): string | null {
  const value = raw.trim()
  if (value === '') return t('settings.connectors.custom.urlRequired')
  const invalid = t('settings.connectors.custom.urlInvalid')
  // `https:host` 这种少了双斜杠的写法，new URL 会自动补全，后端不收。
  if (!/^https?:\/\//i.test(value)) return invalid
  try {
    const { protocol, hostname } = new URL(value)
    if (protocol === 'https:') return null
    return ['localhost', '127.0.0.1', '[::1]'].includes(hostname) ? null : invalid
  } catch {
    return invalid
  }
}

/** 请求头、环境变量里要从报错中去掉的原文。`Bearer xxx` 再单独算一次 xxx。 */
export function secretsOf(values: readonly string[]): string[] {
  return values.flatMap((value) => [value, value.trim().split(/\s+/).pop() ?? ''])
}

/**
 * 保存之后同步一次工具清单，只给一条提示：成功说 `savedTitle`，失败说「已保存，但没能同步」
 * 并附上「重试同步」。不会抛错，连接已经存下了。
 */
export function useSyncAfterSave(): (input: {
  id: string
  name: string
  savedTitle: string
  secrets: readonly string[]
}) => Promise<void> {
  const { t } = useTranslation()
  const api = useMailApi()
  const qc = useQueryClient()

  return async ({ id, name, savedTitle, secrets }) => {
    const sync = async (onDone: (result: ConnectorSyncResult) => void): Promise<void> => {
      try {
        const result = await api.connector.sync(id)
        await qc.invalidateQueries({ queryKey: qk.connectors() })
        onDone(result)
      } catch (err) {
        // 授权失效时服务端会改连接状态，界面要跟着变。
        void qc.invalidateQueries({ queryKey: qk.connectors() })
        toastConnectorFailure(
          t('settings.connectors.custom.syncWarning', { name }),
          withoutSecrets(err, secrets),
          t,
          {
            label: t('settings.connectors.custom.retrySync'),
            onClick: () =>
              void sync((retried) =>
                toastSuccess(
                  t('settings.connectors.syncDone', {
                    inserted: countOf(retried, 'inserted'),
                    updated: countOf(retried, 'updated'),
                    orphaned: countOf(retried, 'orphaned')
                  })
                )
              )
          }
        )
      }
    }
    await sync(() => toastSuccess(savedTitle))
  }
}
