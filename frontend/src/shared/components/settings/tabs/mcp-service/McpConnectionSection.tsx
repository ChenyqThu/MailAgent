// MCP connection address & Cloudflare public-URL guide section.

import * as React from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'

import { Check, Copy } from '@shared/components/icons'
import { openExternal } from '@shared/components/connectors/consoleShared'
import { Button } from '@shared/components/ui/button'
import { CollapseChevron, CollapsibleRegion } from '@shared/components/ui/collapsible'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Input } from '@shared/components/ui/input'
import { StatusText } from '@shared/components/ui/StatusText'
import { useClipboardCopy } from '@shared/hooks/useClipboardCopy'
import { useMailApi } from '@shared/hooks/useMailApi'
import { caps } from '@shared/lib/caps'
import { describeError } from '@shared/lib/describeError'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { applyEnvPatch } from '@shared/state/env'

import { envErrorDetail, settleEnvWrite } from '../../parts/envWrite'
import { Row } from '../../parts/Row'
import { SavedIndicator } from '../../parts/SavedIndicator'
import { useSaveStatus } from '../../parts/saveStatus'
import { Section } from '../../parts/Section'
import {
  CLOUDFLARE_TUNNEL_DOCS_URL,
  hostOf,
  isReachable,
  portOf,
  PUBLIC_URL_ENV_KEY,
  validatePublicUrl,
  type ProbeState,
  type PublicUrlError
} from './mcpServiceUtils'

function CopyIconButton({
  copied,
  onCopy,
  label
}: {
  copied: boolean
  onCopy: () => void
  label: string
}): React.ReactElement {
  return (
    <HoverTip asChild text={label}>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={onCopy}
        aria-label={label}
        className="size-7 shrink-0 px-0 text-ink-fg-2 [&_svg]:size-3.5"
      >
        <span className="icon-swap">
          <span className="icon-swap-item" data-active={copied ? 'true' : 'false'}>
            <Check />
          </span>
          <span className="icon-swap-item" data-active={copied ? 'false' : 'true'}>
            <Copy />
          </span>
        </span>
      </Button>
    </HoverTip>
  )
}

// ── 连接地址 ────────────────────────────────────────────────────────────────

export function ConnectionSection({
  localUrl,
  streamableHttpUrl,
  sseUrl,
  savedPublicUrl,
  activeKeyCount,
  probe,
  onProbe,
  guideOpen,
  onGuideOpenChange,
  onOpenClientInstaller
}: {
  localUrl: string
  streamableHttpUrl: string
  sseUrl: string
  savedPublicUrl: string
  activeKeyCount: number
  probe: ProbeState | null
  onProbe: (p: ProbeState | null) => void
  guideOpen: boolean
  onGuideOpenChange: (open: boolean) => void
  onOpenClientInstaller: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  const api = useMailApi()
  const queryClient = useQueryClient()
  const { copied, copy: writeClipboard } = useClipboardCopy()
  const copy = (value: string, which: string): void =>
    writeClipboard(value, which, {
      onFailed: (error) => toastFailure({ title: t('common.copyFailed'), error, t })
    })

  const isWeb = !caps.envWrite

  const [draft, setDraft] = React.useState(savedPublicUrl)
  const [lastSynced, setLastSynced] = React.useState(savedPublicUrl)
  if (savedPublicUrl !== lastSynced) {
    setLastSynced(savedPublicUrl)
    setDraft(savedPublicUrl)
  }
  const [saving, setSaving] = React.useState(false)
  const [saveStatus, setSaveStatus] = useSaveStatus()
  const [probing, setProbing] = React.useState(false)
  const [urlError, setUrlError] = React.useState<PublicUrlError | null>(null)

  const trimmed = draft.trim()

  async function handleSave(): Promise<void> {
    if (isWeb || saving || trimmed === savedPublicUrl) return
    const invalid = validatePublicUrl(trimmed)
    setUrlError(invalid)
    if (invalid) return
    setSaving(true)
    setSaveStatus('saving')
    try {
      settleEnvWrite(
        await applyEnvPatch({ [PUBLIC_URL_ENV_KEY]: trimmed === '' ? null : trimmed }),
        { hotReload: true }
      )
      setSaveStatus('saved')
      void queryClient.invalidateQueries({ queryKey: qk.mcpService.status() })
    } catch (error) {
      setSaveStatus('failed')
      toastFailure({
        title: t('settings.mcp.publicUrl.saveFailed'),
        error,
        t,
        detail: envErrorDetail(error, t)
      })
    } finally {
      setSaving(false)
    }
  }

  async function handleProbe(): Promise<void> {
    setProbing(true)
    onProbe(null)
    try {
      onProbe({ url: trimmed, outcome: await api.mcpService.probe(trimmed) })
    } catch (err) {
      onProbe({ url: trimmed, outcome: { error: describeError(err, t).message } })
    } finally {
      setProbing(false)
    }
  }

  let probeLine: React.ReactNode = null
  const outcome = probe?.outcome
  if (outcome && 'error' in outcome) {
    probeLine = <span className="text-fail">{outcome.error}</span>
  } else if (outcome) {
    const { result, detail } = outcome
    const cls =
      result === 'reachable' ? undefined : result === 'access_blocked' ? 'text-warn' : 'text-fail'
    probeLine = (
      <span className={cls} data-testid="mcp-probe-result">
        {t(`settings.mcp.probe.${result}`, { detail })}
      </span>
    )
  }

  const showGuide = savedPublicUrl === '' || (probe != null && !isReachable(probe))
  const port = portOf(localUrl)
  const host = hostOf(savedPublicUrl) ?? `<${t('settings.mcp.guide.hostPlaceholder')}>`
  const guideVars = { port, host }

  return (
    <Section
      title={t('settings.mcp.connection.title')}
      helper={t('settings.mcp.connection.helper')}
    >
      <Row label={t('settings.mcp.status.label')}>
        <StatusText>{t('settings.mcp.status.running', { count: activeKeyCount })}</StatusText>
      </Row>

      <Row label={t('settings.mcp.localUrl.label')} helper={t('settings.mcp.localUrl.hint')}>
        <div className="inline-flex items-center gap-1.5 max-w-[300px]">
          <HoverTip asChild text={streamableHttpUrl}>
            <span className="truncate font-mono text-aux text-ink-fg-1">{streamableHttpUrl}</span>
          </HoverTip>
          <CopyIconButton
            copied={copied === 'local'}
            onCopy={() => copy(streamableHttpUrl, 'local')}
            label={t('settings.mcp.localUrl.copy')}
          />
        </div>
      </Row>

      <Row label={t('settings.mcp.sseUrl.label')} helper={t('settings.mcp.sseUrl.hint')}>
        <div className="inline-flex items-center gap-1.5 max-w-[300px]">
          <HoverTip asChild text={sseUrl}>
            <span className="truncate font-mono text-aux text-ink-fg-1">{sseUrl}</span>
          </HoverTip>
          <CopyIconButton
            copied={copied === 'sse'}
            onCopy={() => copy(sseUrl, 'sse')}
            label={t('settings.mcp.sseUrl.copy')}
          />
        </div>
      </Row>

      <Row
        label={t('settings.mcp.publicUrl.label')}
        helper={probeLine ?? t('settings.mcp.publicUrl.hint')}
        htmlFor="mcp-public-url"
        status={<SavedIndicator status={saveStatus} />}
        // 窄窗口里输入框和两个按钮占掉大半行，说明里的长网址会伸到输入框底下。
        className="max-lg:flex-col max-lg:items-stretch max-lg:gap-2"
      >
        <div className="flex flex-col items-end gap-1 max-lg:items-start">
          <div className="flex items-center gap-1.5">
            <Input
              id="mcp-public-url"
              value={draft}
              onChange={(e) => {
                setDraft(e.target.value)
                setUrlError(null)
              }}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
                e.preventDefault()
                void handleSave()
              }}
              placeholder="https://mcp.example.com/mcp"
              className="w-[240px] font-mono"
              spellCheck={false}
              aria-invalid={urlError != null || undefined}
            />
            <Button
              size="sm"
              variant="secondary"
              pending={saving}
              onClick={() => void handleSave()}
              disabled={isWeb || trimmed === savedPublicUrl}
            >
              {t('settings.mcp.publicUrl.save')}
            </Button>
            <Button
              size="sm"
              variant="secondary"
              pending={probing}
              onClick={() => void handleProbe()}
              disabled={trimmed === ''}
            >
              {t('settings.mcp.publicUrl.probe')}
            </Button>
          </div>
          {urlError ? (
            <div role="alert" className="w-full text-aux text-fail">
              {t(`settings.mcp.publicUrl.errors.${urlError}`)}
            </div>
          ) : null}
        </div>
      </Row>

      {showGuide ? (
        <div className="py-2.5">
          <button
            type="button"
            onClick={() => onGuideOpenChange(!guideOpen)}
            aria-expanded={guideOpen}
            aria-controls="mcp-public-url-guide"
            className="flex items-center gap-1.5 rounded-[var(--r-small)] text-left text-aux text-ink-fg-1 transition-colors duration-fast hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
          >
            <CollapseChevron expanded={guideOpen} />
            {t('settings.mcp.guide.toggle')}
          </button>
          <CollapsibleRegion
            expanded={guideOpen}
            id="mcp-public-url-guide"
            bodyClassName="flex flex-col gap-2.5 pt-2 text-aux text-ink-fg-1"
          >
            <p>{t('settings.mcp.guide.intro')}</p>
            <p>
              {t('settings.mcp.guide.recommend')}{' '}
              <Button
                type="button"
                variant="link"
                onClick={() => openExternal(CLOUDFLARE_TUNNEL_DOCS_URL)}
                className="h-auto p-0 font-normal text-ink-fg underline"
              >
                {t('settings.mcp.guide.docsLink')}
              </Button>
            </p>
            <ol className="list-decimal pl-5 flex flex-col gap-1">
              <li>{t('settings.mcp.guide.step1')}</li>
              <li>{t('settings.mcp.guide.step2', guideVars)}</li>
              <li>{t('settings.mcp.guide.step3')}</li>
              <li>{t('settings.mcp.guide.step4', guideVars)}</li>
            </ol>
            <div>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => copy(t('settings.mcp.guide.agentTask', guideVars), 'agent')}
              >
                {copied === 'agent' ? <Check /> : <Copy />}
                {t('settings.mcp.guide.copyForAgent')}
              </Button>
            </div>
          </CollapsibleRegion>
        </div>
      ) : null}

      {!isWeb && api.mcpService.writeClientConfig != null ? (
        <Row
          label={t('settings.mcp.clientConfig.rowTitle')}
          helper={t('settings.mcp.clientConfig.rowHelper')}
        >
          <Button size="sm" variant="secondary" onClick={onOpenClientInstaller}>
            {t('settings.mcp.clientConfig.openButton')}
          </Button>
        </Row>
      ) : null}
    </Section>
  )
}
