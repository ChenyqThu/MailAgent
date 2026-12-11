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
// 主进程读密钥是 .env 优先、没有才读钥匙串，所以 .env 里没有时还要看钥匙串：那里可能留着
// 以前只存在钥匙串里的、或上次没清掉的一份。

import * as React from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Loader2 } from 'lucide-react'

import { isWebBuild } from '@shared/components/connectors/consoleShared'
import { useMailApi } from '@shared/hooks/useMailApi'
import { qk } from '@shared/lib/queryKeys'
import { useEnvStore } from '@shared/state/env'
import type { SecretSlot } from '@shared/api/types'

import { clearStoredSecret, saveStoredSecret, type StoredSecret } from './envWrite'
import { Row } from './Row'
import { SavedIndicator } from './SavedIndicator'
import { useSaveStatus } from './saveStatus'
import { SecretInput } from './SecretInput'

interface EnvSecretFieldProps {
  envKey: StoredSecret['envKey']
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
  const qc = useQueryClient()

  // 远程网页版没有写入接口，同 EnvField。
  const isWeb = isWebBuild()

  const secret: StoredSecret = { envKey, slot: keytarSlot }
  const inEnv = storeState.status === 'ready' && (storeState.snapshot.values[envKey] ?? '') !== ''
  const inKeychain =
    useQuery({
      queryKey: qk.settings.secretsStatus(),
      queryFn: () => api.settings.secretsStatus(),
      enabled: !isWeb && storeState.status === 'ready' && !inEnv,
      staleTime: 30_000
    }).data?.[keytarSlot] === true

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
        hasStored={inEnv || (inKeychain && !isWeb && !loadFailed)}
        placeholder={placeholder}
        disabled={disabled || isWeb || loadFailed}
        save={(value) => saveStoredSecret(api, qc, secret, value, label, t)}
        clear={() => clearStoredSecret(api, qc, secret)}
        onStatus={setStatus}
      />
    </Row>
  )
}
