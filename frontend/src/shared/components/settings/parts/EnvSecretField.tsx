// Sprint 18 §PR D — dual-write secret field (.env + keytar).
//
// Used ONLY for the secrets that Electron-main itself consumes:
//   LLM_API_KEY           — translation + Custom-API chat backend (main proc)
//   LLM_TRANSLATE_API_KEY — 同上，翻译专用
//   MAILAGENT_CLI_API_KEY — CLI write-command auth header (cli_runner)
//
// Other secrets (NOTION_TOKEN / FEISHU_APP_SECRET / ALERT_*_SECRET /
// STATS_REPORT_TOKEN / DASHBOARD_PASSWORD) are consumed ONLY by Python and
// belong to the regular <EnvField control="password" /> path — single-write
// to .env.
//
// 两处写入的先后。主进程读密钥是 .env 优先、没有才读钥匙串，所以以 .env 为准：
//   · 保存先写 .env：没写成就什么都没变；写成而钥匙串没写成，各处用的也已经是新值。
//   · 清除先清钥匙串：没清成就什么都没变；反过来的话，.env 清掉后会读到钥匙串里剩下的
//     那把，界面却显示「未设置」。

import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { Loader2 } from 'lucide-react'

import { isWebBuild } from '@shared/components/connectors/consoleShared'
import { toastFailure } from '@shared/lib/toastFailure'
import { useMailApi } from '@shared/hooks/useMailApi'
import { applyEnvPatch, useEnvStore } from '@shared/state/env'
import type { SecretSlot } from '@shared/api/types'

import { settleEnvWrite } from './envWrite'
import { Row } from './Row'
import { SavedIndicator } from './SavedIndicator'
import { useSaveStatus } from './saveStatus'
import { SecretInput } from './SecretInput'

interface EnvSecretFieldProps {
  envKey: 'LLM_API_KEY' | 'LLM_TRANSLATE_API_KEY' | 'MAILAGENT_CLI_API_KEY'
  keytarSlot: SecretSlot
  label: string
  helper?: React.ReactNode
  placeholder?: string
  disabled?: boolean
  className?: string
}

export function EnvSecretField({
  envKey,
  keytarSlot,
  label,
  helper,
  placeholder,
  disabled = false,
  className
}: EnvSecretFieldProps): React.ReactElement {
  const { t } = useTranslation()
  const id = React.useId()
  const storeState = useEnvStore((s) => s.state)
  const [status, setStatus] = useSaveStatus()
  const api = useMailApi()

  // 远程网页版没有写入接口，同 EnvField。
  const isWeb = isWebBuild()

  async function save(value: string): Promise<void> {
    settleEnvWrite(await applyEnvPatch({ [envKey]: value }))
    try {
      await api.settings.setSecret(keytarSlot, value)
    } catch (error) {
      toastFailure({
        title: t('settings.envField.keychainFailed', { label }),
        error,
        t,
        detail: t('settings.envField.keychainFailedHint')
      })
    }
  }

  async function clear(): Promise<void> {
    await api.settings.clearSecret(keytarSlot)
    settleEnvWrite(await applyEnvPatch({ [envKey]: null }))
  }

  if (storeState.status === 'idle' || storeState.status === 'loading') {
    return (
      <Row label={label} helper={helper} className={className}>
        <Loader2 className="size-4 animate-spin text-ink-fg-3" aria-label="loading" />
      </Row>
    )
  }

  const loadFailed = storeState.status === 'error'

  return (
    <Row
      label={label}
      helper={
        loadFailed ? (
          <>
            {helper}
            <span className="block text-ink-fg-3">{t('settings.env.loadError')}</span>
          </>
        ) : (
          helper
        )
      }
      className={className}
      htmlFor={id}
      status={<SavedIndicator status={status} />}
    >
      <SecretInput
        id={id}
        secretKey={envKey}
        name={label}
        hasStored={!loadFailed && (storeState.snapshot.values[envKey] ?? '') !== ''}
        placeholder={placeholder}
        disabled={disabled || isWeb || loadFailed}
        save={save}
        clear={clear}
        onStatus={setStatus}
      />
    </Row>
  )
}
