// Settings → Accounts → 内置托管 DavMail 卡片（一键部署、O365 Graph 模式切换、内置认证复用）。

import * as React from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  Play,
  RefreshCw,
  Server,
  Square
} from 'lucide-react'
import { useTranslation } from 'react-i18next'

import type { DavMailReauthResult, DavMailReauthStart, MailApi } from '@shared/api/types'
import { isWebBuild } from '@shared/components/connectors/consoleShared'
import { AdvancedDisclosure } from '@shared/components/settings/parts/AdvancedDisclosure'
import { Button } from '@shared/components/ui/button'
import { Input } from '@shared/components/ui/input'
import { SegmentedControl } from '@shared/components/ui/segmented'
import { Switch } from '@shared/components/ui/switch'
import {
  DAVMAIL_MANAGED_IPC,
  DAVMAIL_NATIVE_REDIRECT_URI,
  DAVMAIL_OFFICIAL_CLIENT_ID,
  computeOAuthConfigFingerprint,
  normalizeAccountEmail,
  type DavmailAuthPreset,
  type DavmailManagedProgressEvent,
  type DavmailManagedStatus
} from '@shared/davmailManagedContract'
import { useMailApi } from '@shared/hooks/useMailApi'
import { canInvokeElectronIpc, invokeIpc, onIpcEvent } from '@shared/ipc/client'
import { cn } from '@shared/lib/cn'
import { errorMessage } from '@shared/lib/ipcErrors'
import { qk } from '@shared/lib/queryKeys'
import { useEnvStore } from '@shared/state/env'
import { authExpiryLevel } from '@shared/lib/davmailThresholds'
import { useRestartStore } from '@shared/state/restart'
import { toastError, toastSuccess } from '@shared/state/toast'

import { DavMailAuthFlow } from './DavMailAuthFlow'
import { authExpiryLabel } from './reauthUi'

interface OidcOverrides {
  clientId: string
  tenantId: string
  redirectUri: string
  scope: string
}

const EMPTY_OIDC_OVERRIDES: OidcOverrides = {
  clientId: '',
  tenantId: '',
  redirectUri: '',
  scope: ''
}

function isManagedAuthReady(
  status: DavmailManagedStatus | null | undefined,
  targetEmail: string,
  targetFingerprint: string
): boolean {
  if (!status?.running || !status.installed) return false
  const deployedFp =
    status.config?.configFingerprint ??
    (status.config?.authPreset ? computeOAuthConfigFingerprint(status.config) : undefined)
  if (!deployedFp || deployedFp !== targetFingerprint) return false
  if (!status.config?.hasToken || !targetEmail) return false
  return (
    status.verifiedAccount === targetEmail &&
    status.verifiedConfigFingerprint === targetFingerprint
  )
}

function isManagedStatus(v: unknown): v is DavmailManagedStatus {
  if (!v || typeof v !== 'object') return false
  const s = v as Partial<DavmailManagedStatus>
  return (
    typeof s.installed === 'boolean' &&
    typeof s.running === 'boolean' &&
    Boolean(s.java && typeof s.java === 'object') &&
    Boolean(s.ports && typeof s.ports === 'object') &&
    Boolean(s.config && typeof s.config === 'object')
  )
}

function isManagedProgressEvent(v: unknown): v is DavmailManagedProgressEvent {
  if (!v || typeof v !== 'object') return false
  const ev = v as Partial<DavmailManagedProgressEvent>
  return typeof ev.stage === 'string' && typeof ev.message === 'string'
}

export interface DavMailManagedCardProps {
  userEmail: string
}

export function DavMailManagedCard({
  userEmail
}: DavMailManagedCardProps): React.ReactElement | null {
  if (isWebBuild() || !canInvokeElectronIpc()) return null
  return <DavMailManagedCardBody userEmail={userEmail} />
}

function DavMailManagedCardBody({ userEmail }: DavMailManagedCardProps): React.ReactElement {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const api = useMailApi() as Partial<MailApi>
  const markRestartRequired = useRestartStore((s) => s.markRestartRequired)

  const [status, setStatus] = React.useState<DavmailManagedStatus | null>(null)
  const [authPreset, setAuthPreset] = React.useState<DavmailAuthPreset>('official_oidc')
  const [overridesByPreset, setOverridesByPreset] = React.useState<
    Record<DavmailAuthPreset, OidcOverrides>
  >({
    official_oidc: { ...EMPTY_OIDC_OVERRIDES },
    outlook_sim: { ...EMPTY_OIDC_OVERRIDES }
  })
  const [downloadJreIfMissing, setDownloadJreIfMissing] = React.useState(true)
  const [busyAction, setBusyAction] = React.useState<
    'setup' | 'start' | 'stop' | 'restart' | 'restartBackend' | null
  >(null)
  const [progress, setProgress] = React.useState<DavmailManagedProgressEvent | null>(null)
  const [deployError, setDeployError] = React.useState<string | null>(null)
  const [authOpen, setAuthOpen] = React.useState(false)
  const [needsServiceRestart, setNeedsServiceRestart] = React.useState(false)

  const davmailHealthQuery = useQuery({
    queryKey: qk.admin.davmailHealth(),
    queryFn: () => api.admin!.davmailHealth(),
    enabled: Boolean(api.admin?.davmailHealth),
    staleTime: 30_000,
    retry: false
  })
  const authDaysLeft = davmailHealthQuery.data?.auth_days_left ?? null
  const authLevel = authExpiryLevel(authDaysLeft)

  const hydratedRef = React.useRef(false)
  const officialOidc = overridesByPreset.official_oidc
  const updateOfficialField = (field: keyof OidcOverrides, value: string): void => {
    setOverridesByPreset((prev) => ({
      ...prev,
      official_oidc: {
        ...prev.official_oidc,
        [field]: value
      }
    }))
  }

  const targetEmail = normalizeAccountEmail(userEmail)
  const targetFingerprint = computeOAuthConfigFingerprint(
    authPreset === 'official_oidc'
      ? {
          authPreset,
          clientId: officialOidc.clientId,
          tenantId: officialOidc.tenantId,
          redirectUri: officialOidc.redirectUri,
          scope: officialOidc.scope
        }
      : { authPreset: 'outlook_sim' }
  )
  const deployedFingerprint =
    status?.config?.configFingerprint ??
    (status?.config?.authPreset ? computeOAuthConfigFingerprint(status.config) : undefined)
  const configMatches = Boolean(
    status?.installed && deployedFingerprint && deployedFingerprint === targetFingerprint
  )
  const authReady = isManagedAuthReady(status, targetEmail, targetFingerprint)

  const applyStatusSnapshot = React.useCallback((next: DavmailManagedStatus): void => {
    setStatus(next)
    if (!hydratedRef.current) {
      hydratedRef.current = true
      const cfg = next.config
      if (cfg?.authPreset) setAuthPreset(cfg.authPreset)
      if (cfg?.authPreset === 'official_oidc') {
        setOverridesByPreset((prev) => ({
          ...prev,
          official_oidc: {
            clientId:
              cfg.clientId && cfg.clientId !== DAVMAIL_OFFICIAL_CLIENT_ID ? cfg.clientId : '',
            tenantId: cfg.tenantId && cfg.tenantId !== 'common' ? cfg.tenantId : '',
            redirectUri:
              cfg.redirectUri && cfg.redirectUri !== DAVMAIL_NATIVE_REDIRECT_URI
                ? cfg.redirectUri
                : '',
            scope: cfg.scope ?? ''
          }
        }))
      }
    }
  }, [])

  React.useEffect(() => {
    let alive = true
    void Promise.resolve(invokeIpc(DAVMAIL_MANAGED_IPC.status))
      .then((res) => {
        if (alive && isManagedStatus(res)) applyStatusSnapshot(res)
      })
      .catch(() => undefined)
    const unsub = onIpcEvent(DAVMAIL_MANAGED_IPC.progress, (ev) => {
      if (alive && isManagedProgressEvent(ev)) setProgress(ev)
    })
    return () => {
      alive = false
      unsub()
    }
  }, [applyStatusSnapshot])

  const handleSetup = async (): Promise<void> => {
    setBusyAction('setup')
    setDeployError(null)
    setProgress(null)
    try {
      const res = await invokeIpc(DAVMAIL_MANAGED_IPC.setup, {
        userEmail: userEmail.trim() || undefined,
        authPreset,
        ...(authPreset === 'official_oidc'
          ? {
              clientId: officialOidc.clientId.trim() || undefined,
              tenantId: officialOidc.tenantId.trim() || undefined,
              redirectUri: officialOidc.redirectUri.trim() || undefined,
              scope: officialOidc.scope.trim() || undefined
            }
          : {}),
        downloadJreIfMissing,
        commitToEnv: true
      })
      if (!res?.ok) {
        const msg = res?.error?.message ?? '部署失败'
        setDeployError(msg)
        toastError(t('settings.accounts.davmail.managed.deployFail'), msg)
        return
      }
      if (isManagedStatus(res.status)) {
        applyStatusSnapshot(res.status)
      }
      toastSuccess(t('settings.accounts.davmail.managed.deployOk'))
      void useEnvStore.getState().refresh()
      void queryClient.invalidateQueries({ queryKey: qk.admin.davmailHealth() })
      if (res.pendingAuth || !isManagedAuthReady(res.status, targetEmail, targetFingerprint)) {
        setAuthOpen(true)
      }
      if (res.restartRequired) {
        markRestartRequired(['DAVMAIL_MANAGED', 'DAVMAIL_IMAP_PORT', 'DAVMAIL_SMTP_PORT'])
        setNeedsServiceRestart(true)
      }
    } catch (err) {
      const msg = errorMessage(err)
      setDeployError(msg)
      toastError(t('settings.accounts.davmail.managed.deployFail'), msg)
    } finally {
      setBusyAction(null)
    }
  }

  const handleLifecycle = async (action: 'start' | 'stop' | 'restart'): Promise<void> => {
    setBusyAction(action)
    try {
      const channel =
        action === 'start'
          ? DAVMAIL_MANAGED_IPC.start
          : action === 'stop'
            ? DAVMAIL_MANAGED_IPC.stop
            : DAVMAIL_MANAGED_IPC.restart
      const res = await invokeIpc(channel)
      if (!res?.ok) {
        toastError(
          t('settings.accounts.davmail.managed.actionFail'),
          res?.error?.message ?? '操作失败'
        )
        return
      }
      if (isManagedStatus(res.status)) {
        applyStatusSnapshot(res.status)
      }
      void queryClient.invalidateQueries({ queryKey: qk.admin.davmailHealth() })
    } catch (err) {
      toastError(t('settings.accounts.davmail.managed.actionFail'), errorMessage(err))
    } finally {
      setBusyAction(null)
    }
  }

  const handleRestartBackend = async (): Promise<void> => {
    if (!api.services?.restart) return
    setBusyAction('restartBackend')
    try {
      const [mailSyncRes, serveApiRes] = await Promise.all([
        api.services.restart('mail-sync').catch((err: unknown) => ({
          ok: false as const,
          error: { code: 'E_RESTART', message: errorMessage(err) }
        })),
        api.services.restart('serve-api').catch((err: unknown) => ({
          ok: false as const,
          error: { code: 'E_RESTART', message: errorMessage(err) }
        }))
      ])
      const failedServices: string[] = []
      const details: string[] = []
      if (!mailSyncRes?.ok) {
        failedServices.push('mail-sync')
        if (mailSyncRes?.error?.message) details.push(`mail-sync: ${mailSyncRes.error.message}`)
      }
      if (!serveApiRes?.ok) {
        failedServices.push('serve-api')
        if (serveApiRes?.error?.message) details.push(`serve-api: ${serveApiRes.error.message}`)
      }
      if (failedServices.length > 0) {
        toastError(
          t('settings.accounts.davmail.managed.restartServicesPartialFail', {
            services: failedServices.join(', ')
          }),
          details.join('; ') || failedServices.join(', ')
        )
        return
      }
      useRestartStore.getState().clearRestart()
      setNeedsServiceRestart(false)
      toastSuccess(t('settings.accounts.davmail.managed.restartBackendOk'))
      void queryClient.invalidateQueries({ queryKey: qk.admin.davmailHealth() })
      void queryClient.invalidateQueries({ queryKey: qk.folder.all() })
    } catch (err) {
      toastError(t('settings.accounts.davmail.managed.restartBackendFail'), errorMessage(err))
    } finally {
      setBusyAction(null)
    }
  }

  const startManagedAuth = async (): Promise<DavMailReauthStart> => {
    const res = await invokeIpc(DAVMAIL_MANAGED_IPC.authStart, {
      userEmail: userEmail.trim() || undefined
    })
    if (!res.ok) {
      throw Object.assign(new Error(res.message), { code: res.code })
    }
    return res.data
  }

  const completeManagedAuth = async (
    sessionId: string,
    callback: string
  ): Promise<DavMailReauthResult> => {
    const res = await invokeIpc(DAVMAIL_MANAGED_IPC.authComplete, {
      sessionId,
      callback,
      userEmail: userEmail.trim() || undefined
    })
    if (res?.ok) {
      if (isManagedStatus(res.status)) {
        applyStatusSnapshot(res.status)
      }
      if (res.restartRequired) {
        markRestartRequired([
          'MAILAGENT_BACKEND',
          'DAVMAIL_MANAGED',
          'DAVMAIL_IMAP_PORT',
          'DAVMAIL_SMTP_PORT',
          'USER_EMAIL'
        ])
        setNeedsServiceRestart(true)
      } else {
        useRestartStore.getState().clearRestart()
        setNeedsServiceRestart(false)
      }
      void useEnvStore.getState().refresh()
    }
    return res
  }

  const statusText = status?.running
    ? t('settings.accounts.davmail.managed.statusRunning', {
        imapPort: status.ports?.imapPort ?? 1143,
        smtpPort: status.ports?.smtpPort ?? 1025
      })
    : status?.installed
      ? t('settings.accounts.davmail.managed.statusStopped')
      : t('settings.accounts.davmail.managed.statusNotInstalled')

  const javaSourceLabel =
    status?.java?.source === 'managed'
      ? t('settings.accounts.davmail.managed.javaSourceManaged')
      : t('settings.accounts.davmail.managed.javaSourceSystem')

  return (
    <div className="px-[var(--settings-tile-px,1rem)] py-[var(--settings-tile-py,0.875rem)] space-y-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <Server size={15} className="text-ink-fg-2 shrink-0" aria-hidden="true" />
            <span className="text-aux font-medium text-ink-fg">
              {t('settings.accounts.davmail.managed.title', {
                version: status?.version ?? '7.1.0-4498'
              })}
            </span>
          </div>
          <p className="text-aux text-ink-fg-2 mt-0.5 leading-relaxed">
            {t('settings.accounts.davmail.managed.subtitle')}
          </p>
        </div>
        <span
          role="status"
          className={cn(
            'shrink-0 rounded-md border px-2 py-0.5 text-aux',
            status?.running
              ? 'border-ok/30 bg-ok/10 text-ok'
              : status?.installed
                ? 'border-ink-border bg-ink-2 text-ink-fg-2'
                : 'border-warn/30 bg-warn/10 text-warn'
          )}
        >
          {statusText}
        </span>
      </div>

      {/* Java 运行环境状态 */}
      <div className="rounded-lg border border-ink-border-soft bg-ink-2/50 px-3 py-2 space-y-2">
        {status?.java?.found ? (
          <div className="flex items-center gap-2 text-aux text-ok">
            <CheckCircle2 size={14} className="shrink-0" aria-hidden="true" />
            <span>
              {t('settings.accounts.davmail.managed.javaReady', {
                version: status.java?.version ?? String(status.java?.major ?? ''),
                source: javaSourceLabel
              })}
            </span>
          </div>
        ) : (
          <>
            <div className="flex items-center gap-2 text-aux text-warn">
              <AlertTriangle size={14} className="shrink-0" aria-hidden="true" />
              <span>{t('settings.accounts.davmail.managed.javaMissing')}</span>
            </div>
            <div className="flex items-center justify-between gap-2">
              <label htmlFor="davmail-download-jre" className="text-aux text-ink-fg-1 cursor-pointer">
                {t('settings.accounts.davmail.managed.downloadJreLabel')}
              </label>
              <Switch
                id="davmail-download-jre"
                checked={downloadJreIfMissing}
                onCheckedChange={setDownloadJreIfMissing}
              />
            </div>
          </>
        )}
      </div>

      {status?.externalBridgeUp ? (
        <div className="flex items-start gap-2 rounded-lg border border-warn/30 bg-warn/10 px-3 py-2 text-aux text-ink-fg-1">
          <AlertTriangle size={14} className="mt-0.5 shrink-0 text-warn" aria-hidden="true" />
          <span>
            {t('settings.accounts.davmail.managed.externalDetected', {
              imapPort: status.ports?.imapPort ?? 1143,
              smtpPort: status.ports?.smtpPort ?? 1025
            })}
          </span>
        </div>
      ) : null}

      {/* O365 Graph 模式选择 */}
      <div className="space-y-2">
        <div className="text-aux font-medium text-ink-fg">
          {t('settings.accounts.davmail.managed.presetLabel')}
        </div>
        <SegmentedControl<DavmailAuthPreset>
          value={authPreset}
          onChange={setAuthPreset}
          fluid
          tone="accent"
          ariaLabel={t('settings.accounts.davmail.managed.presetLabel')}
          options={[
            {
              value: 'official_oidc',
              label: t('settings.accounts.davmail.managed.presetOfficialTitle')
            },
            {
              value: 'outlook_sim',
              label: t('settings.accounts.davmail.managed.presetOutlookTitle')
            }
          ]}
        />
        <p className="text-aux text-ink-fg-2 leading-relaxed">
          {authPreset === 'official_oidc'
            ? t('settings.accounts.davmail.managed.presetOfficialDesc')
            : t('settings.accounts.davmail.managed.presetOutlookDesc')}
        </p>
      </div>

      {authPreset === 'official_oidc' ? (
        <AdvancedDisclosure label={t('settings.accounts.davmail.managed.oidcOptionsTitle')}>
          <div className="grid grid-cols-1 gap-2.5 p-3 sm:grid-cols-2">
            <label className="space-y-1">
              <span className="block text-aux text-ink-fg-2">
                {t('settings.accounts.davmail.managed.clientIdLabel')}
              </span>
              <Input
                value={officialOidc.clientId}
                onChange={(e) => updateOfficialField('clientId', e.target.value)}
                placeholder={t('settings.accounts.davmail.managed.clientIdPlaceholder', {
                  defaultId: DAVMAIL_OFFICIAL_CLIENT_ID
                })}
                spellCheck={false}
              />
            </label>
            <label className="space-y-1">
              <span className="block text-aux text-ink-fg-2">
                {t('settings.accounts.davmail.managed.tenantIdLabel')}
              </span>
              <Input
                value={officialOidc.tenantId}
                onChange={(e) => updateOfficialField('tenantId', e.target.value)}
                placeholder={t('settings.accounts.davmail.managed.tenantIdPlaceholder')}
                spellCheck={false}
              />
            </label>
            <label className="space-y-1 sm:col-span-2">
              <span className="block text-aux text-ink-fg-2">
                {t('settings.accounts.davmail.managed.redirectUriLabel')}
              </span>
              <Input
                value={officialOidc.redirectUri}
                onChange={(e) => updateOfficialField('redirectUri', e.target.value)}
                placeholder={DAVMAIL_NATIVE_REDIRECT_URI}
                spellCheck={false}
              />
            </label>
            <label className="space-y-1 sm:col-span-2">
              <span className="block text-aux text-ink-fg-2">
                {t('settings.accounts.davmail.managed.scopeLabel')}
              </span>
              <Input
                value={officialOidc.scope}
                onChange={(e) => updateOfficialField('scope', e.target.value)}
                placeholder={t('settings.accounts.davmail.managed.scopePlaceholder')}
                spellCheck={false}
              />
            </label>
          </div>
        </AdvancedDisclosure>
      ) : null}

      {/* 一键部署与运行控制 */}
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="button"
          size="sm"
          disabled={busyAction !== null}
          onClick={() => void handleSetup()}
        >
          {busyAction === 'setup' ? <Loader2 className="size-3.5 animate-spin" /> : null}
          {busyAction === 'setup'
            ? t('settings.accounts.davmail.managed.deploying')
            : status?.installed
              ? t('settings.accounts.davmail.managed.reconfigureAction')
              : t('settings.accounts.davmail.managed.deployAction')}
        </Button>

        {status?.installed && !status.running ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={busyAction !== null}
            onClick={() => void handleLifecycle('start')}
          >
            <Play size={13} />
            {t('settings.accounts.davmail.managed.startAction')}
          </Button>
        ) : null}

        {status?.running ? (
          <>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              disabled={busyAction !== null}
              onClick={() => void handleLifecycle('restart')}
            >
              <RefreshCw size={13} />
              {t('settings.accounts.davmail.managed.restartAction')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busyAction !== null}
              onClick={() => void handleLifecycle('stop')}
            >
              <Square size={12} />
              {t('settings.accounts.davmail.managed.stopAction')}
            </Button>
          </>
        ) : null}
      </div>

      {busyAction === 'setup' && progress ? (
        <div className="rounded-lg border border-ink-border-soft bg-ink-2/60 px-3 py-2 text-aux text-ink-fg-1">
          {progress.message}
        </div>
      ) : null}

      {deployError ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-lg border border-fail/30 bg-fail/10 px-3 py-2 text-aux text-fail"
        >
          <AlertTriangle size={14} className="mt-0.5 shrink-0" />
          <span>{deployError}</span>
        </div>
      ) : null}

      {/* 内置授权引导（部署并启动后立即可做首次登录或切换授权） */}
      {status?.running ? (
        <div className="space-y-2.5 pt-1">
          {!configMatches ? (
            <div className="flex items-start gap-2 rounded-lg border border-warn/30 bg-warn/10 px-3 py-2 text-aux text-warn">
              <AlertTriangle size={14} className="mt-0.5 shrink-0" aria-hidden="true" />
              <span>{t('settings.accounts.davmail.managed.configChangedPending')}</span>
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={cn('text-aux', authReady ? 'text-ok' : 'text-warn')}>
                    {authReady
                      ? t('settings.accounts.davmail.managed.tokenReady')
                      : t('settings.accounts.davmail.managed.tokenMissing')}
                  </span>
                  {authReady && authDaysLeft != null ? (
                    <span
                      className={cn(
                        'text-aux',
                        authLevel === 'critical'
                          ? 'text-fail'
                          : authLevel === 'warning'
                            ? 'text-warn'
                            : 'text-ink-fg-2'
                      )}
                      title={davmailHealthQuery.data?.auth_expires_at ?? undefined}
                    >
                      · {authExpiryLabel(t, authDaysLeft)}
                    </span>
                  ) : null}
                </div>
                {authReady ? (
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={() => setAuthOpen((v) => !v)}
                  >
                    {t('settings.accounts.davmail.managed.reauthToggle')}
                  </Button>
                ) : null}
              </div>

              {!authReady || authOpen ? (
                <DavMailAuthFlow
                  variant="inline"
                  mode={authReady ? 'reauth' : 'initial'}
                  inputId="davmail-managed-auth-callback"
                  startAuth={startManagedAuth}
                  completeAuth={completeManagedAuth}
                  onSuccess={() => {
                    setAuthOpen(false)
                    void Promise.resolve(invokeIpc(DAVMAIL_MANAGED_IPC.status))
                      .then((next) => {
                        if (isManagedStatus(next)) applyStatusSnapshot(next)
                      })
                      .catch(() => undefined)
                    void queryClient.invalidateQueries({ queryKey: qk.admin.davmailHealth() })
                    void queryClient.invalidateQueries({ queryKey: qk.admin.systemAlerts() })
                    void queryClient.invalidateQueries({ queryKey: qk.folder.all() })
                  }}
                />
              ) : null}
            </>
          )}
        </div>
      ) : null}

      {needsServiceRestart && api.services?.restart ? (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-warn/30 bg-warn/10 px-3 py-2">
          <span className="text-aux text-ink-fg-1">
            {t('settings.accounts.davmail.managed.restartBackendNow')}
          </span>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={busyAction !== null}
            onClick={() => void handleRestartBackend()}
          >
            {busyAction === 'restartBackend' ? <Loader2 className="size-3.5 animate-spin" /> : null}
            {t('settings.accounts.davmail.managed.restartAction')}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
