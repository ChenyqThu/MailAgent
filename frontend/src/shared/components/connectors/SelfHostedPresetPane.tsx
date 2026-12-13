import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'
import { Loader2 } from 'lucide-react'

import { useMailApi } from '@shared/hooks/useMailApi'
import { caps } from '@shared/lib/caps'
import { cn } from '@shared/lib/cn'
import { qk } from '@shared/lib/queryKeys'
import type { SelfHostedPresetEntry } from '@shared/api/types'
import { TechnicalDetails } from '@shared/components/agents/TechnicalDetails'
import { Button } from '@shared/components/ui/button'
import { Input } from '@shared/components/ui/input'
import { FieldError } from '@shared/components/settings/parts/FieldError'

import { CatalogLogo } from './CatalogDetailPane'
import { endpointError, secretsOf, useSyncAfterSave } from './connectionForm'
import { PILL_BASE, withoutSecrets } from './consoleShared'
import { SubmitError } from './parts'

export function SelfHostedPresetPane({
  preset,
  onConnected
}: {
  preset: SelfHostedPresetEntry
  onConnected(connectorId: string): void
}): React.ReactElement {
  const { t } = useTranslation()
  const api = useMailApi()
  const qc = useQueryClient()
  const isWeb = !caps.connectorSetup

  const [serverUrl, setServerUrl] = React.useState(preset.default_server_url)
  const [token, setToken] = React.useState('')
  const [saving, setSaving] = React.useState(false)
  const [urlError, setUrlError] = React.useState<string | null>(null)
  const [failure, setFailure] = React.useState<unknown>(null)
  const syncAfterSave = useSyncAfterSave()

  async function handleConnect(e: React.FormEvent): Promise<void> {
    e.preventDefault()
    setFailure(null)
    const cleanedUrl = serverUrl.trim()
    const invalid = endpointError(cleanedUrl, t)
    setUrlError(invalid)
    if (invalid !== null) {
      document.getElementById('preset-server-url')?.focus()
      return
    }
    if (!api.connector.createCustom) return

    const trimmedToken = token.trim()
    const headers: Record<string, string> = trimmedToken
      ? { [preset.auth_header]: `${preset.auth_prefix}${trimmedToken}` }
      : {}

    const secrets = secretsOf([trimmedToken])

    setSaving(true)
    try {
      await api.connector.createCustom({
        connector_id: preset.connector_id,
        display_name: preset.display_name,
        transport: preset.transport,
        server_url: cleanedUrl,
        headers
      })
      setToken('')
      await qc.invalidateQueries({ queryKey: qk.connectors() })
      await qc.invalidateQueries({ queryKey: qk.connectorCatalog() })
      await syncAfterSave({
        id: preset.connector_id,
        name: preset.display_name,
        savedTitle: t('settings.connectors.custom.created', { name: preset.display_name }),
        secrets
      })
      onConnected(preset.connector_id)
    } catch (submitErr) {
      setFailure(withoutSecrets(submitErr, secrets))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div>
      <div className="flex items-start gap-3">
        <CatalogLogo entry={preset} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-lead font-medium text-ink-fg">{preset.display_name}</h2>
            <span className={cn(PILL_BASE, 'bg-ink-4 text-aux text-ink-fg-2')}>
              {t('settings.connectors.selfHosted.badge')}
            </span>
          </div>
          <p className="mt-1 text-aux leading-relaxed text-ink-fg-2">
            {t(preset.description_key)}
          </p>
        </div>
      </div>

      <form
        noValidate
        onSubmit={(e) => void handleConnect(e)}
        className="mt-4 space-y-3 rounded-[var(--r-card)] border border-ink-border bg-ink-2 p-4"
      >
        <div>
          <label
            htmlFor="preset-server-url"
            className="mb-1 block text-aux font-medium text-ink-fg-1"
          >
            {t('settings.connectors.selfHosted.serverUrlLabel')}
          </label>
          <Input
            id="preset-server-url"
            type="url"
            value={serverUrl}
            onChange={(e) => {
              setServerUrl(e.target.value)
              setUrlError(null)
            }}
            onBlur={() => {
              if (serverUrl.trim() !== '') setUrlError(endpointError(serverUrl, t))
            }}
            aria-invalid={urlError !== null}
            aria-describedby={
              urlError !== null ? 'preset-server-url-error' : 'preset-server-url-hint'
            }
            placeholder={preset.url_placeholder}
            disabled={isWeb || saving}
            className="font-mono text-aux"
          />
          <FieldError id="preset-server-url-error" message={urlError} />
          <p id="preset-server-url-hint" className="mt-1 text-aux text-ink-fg-3">
            {t('settings.connectors.selfHosted.serverUrlHint')}
          </p>
        </div>

        <div>
          <label
            htmlFor="preset-access-token"
            className="mb-1 block text-aux font-medium text-ink-fg-1"
          >
            {t('settings.connectors.selfHosted.tokenLabel')}
          </label>
          <Input
            id="preset-access-token"
            type="password"
            value={token}
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setToken(e.target.value)}
            placeholder={t('settings.connectors.selfHosted.tokenPlaceholder')}
            disabled={isWeb || saving}
            className="font-mono text-aux"
          />
          <p className="mt-1 text-aux text-ink-fg-3">
            {t('settings.connectors.selfHosted.tokenHint')}
          </p>
          <TechnicalDetails
            raw={t('settings.connectors.selfHosted.tokenTechnical')}
            className="mt-1"
          />
        </div>

        {isWeb ? (
          <p className="text-aux text-ink-fg-3">
            {t('settings.connectors.selfHosted.webDisabled')}
          </p>
        ) : null}

        {failure !== null ? <SubmitError error={failure} /> : null}

        <div className="flex items-center gap-2 pt-1">
          <Button
            type="submit"
            size="sm"
            disabled={isWeb || saving || !api.connector.createCustom}
            // 不让按下按钮触发输入框失焦校验：说明一出现按钮会下移，这次点击就落空了。
            onMouseDown={(e) => e.preventDefault()}
          >
            {saving ? <Loader2 className="size-3.5 animate-spin" /> : null}
            {t('settings.connectors.selfHosted.connectAndSync')}
          </Button>
        </div>
      </form>
    </div>
  )
}
