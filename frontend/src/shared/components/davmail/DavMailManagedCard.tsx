// Settings → Accounts → 内置托管 DavMail 卡片（一键部署、O365 Graph 模式切换、内置认证复用）。

import * as React from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, CheckCircle2, Play, RefreshCw, Server, Square } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import type { DavMailReauthResult, DavMailReauthStart, MailApi } from '@shared/api/types'
import { AdvancedDisclosure } from '@shared/components/settings/parts/AdvancedDisclosure'
import { CopyDetailsButton } from '@shared/components/feedback/QueryErrorState'
import { Skeleton } from '@shared/components/feedback/LoadingSkeleton'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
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
  type DavmailManagedError,
  type DavmailManagedProgressEvent,
  type DavmailManagedStatus
} from '@shared/davmailManagedContract'
import { useMailApi } from '@shared/hooks/useMailApi'
import { invokeIpc, onIpcEvent } from '@shared/ipc/client'
import { caps } from '@shared/lib/caps'
import { cn } from '@shared/lib/cn'
import { describeError } from '@shared/lib/describeError'
import { qk } from '@shared/lib/queryKeys'
import { useEnvStore } from '@shared/state/env'
import { authExpiryLevel } from '@shared/lib/davmailThresholds'
import { toastFailure } from '@shared/lib/toastFailure'
import { restartBackendServices, useRestartStore } from '@shared/state/restart'
import { toastSuccess } from '@shared/state/toast'

import { DavMailAuthFlow } from './DavMailAuthFlow'
import { authExpiryLabel, formatAuthTime, ManagedAuthError } from './reauthUi'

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

/** 状态标签。运行中时地址和端口放在悬停说明里，标签本身只说状态。 */
function StatusBadge({
  running,
  installed,
  label,
  tip
}: {
  running: boolean
  installed: boolean
  label: string
  tip: string | null
}): React.ReactElement {
  const badge = (
    <span
      role="status"
      tabIndex={tip ? 0 : undefined}
      className={cn(
        'shrink-0 rounded-md border px-2 py-0.5 text-aux',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70',
        running
          ? 'border-ok/30 bg-ok/10 text-ok'
          : installed
            ? 'border-ink-border bg-ink-2 text-ink-fg-2'
            : 'border-warn/30 bg-warn/10 text-warn'
      )}
    >
      {label}
    </span>
  )
  return tip ? (
    <HoverTip portal text={tip} className="shrink-0">
      {badge}
    </HoverTip>
  ) : (
    badge
  )
}

/** 主进程回来的 `message` 按约定已经是给用户看的一句话（见 davmailManagedContract），
 *  技术原因在 `detail` 里；没有 message 时不补，由标题说明哪个动作失败。 */
function managedErrorText(error: DavmailManagedError | undefined): string | null {
  return error?.message || null
}

export function DavMailManagedCard({
  userEmail
}: DavMailManagedCardProps): React.ReactElement | null {
  if (!caps.localServices) return null
  return <DavMailManagedCardBody userEmail={userEmail} />
}

function DavMailManagedCardBody({ userEmail }: DavMailManagedCardProps): React.ReactElement {
  const { t, i18n } = useTranslation()
  const queryClient = useQueryClient()
  const api = useMailApi() as Partial<MailApi>
  const markRestartRequired = useRestartStore((s) => s.markRestartRequired)

  const [status, setStatus] = React.useState<DavmailManagedStatus | null>(null)
  // status 为 null 时分不清「还没读到」和「读失败」，也不能当成「未部署」。
  const [statusState, setStatusState] = React.useState<'loading' | 'ready' | 'error'>('loading')
  const [authPreset, setAuthPreset] = React.useState<DavmailAuthPreset>('official_oidc')
  const [overridesByPreset, setOverridesByPreset] = React.useState<
    Record<DavmailAuthPreset, OidcOverrides>
  >({
    official_oidc: { ...EMPTY_OIDC_OVERRIDES },
    outlook_sim: { ...EMPTY_OIDC_OVERRIDES }
  })
  const [downloadJreIfMissing, setDownloadJreIfMissing] = React.useState(true)
  const [busyAction, setBusyAction] = React.useState<'setup' | 'start' | 'stop' | 'restart' | null>(
    null
  )
  const [progress, setProgress] = React.useState<DavmailManagedProgressEvent | null>(null)
  const [deployError, setDeployError] = React.useState<Omit<DavmailManagedError, 'code'> | null>(
    null
  )
  const [authOpen, setAuthOpen] = React.useState(false)
  const needsServiceRestart = useRestartStore((s) => s.changedKeys.includes('DAVMAIL_MANAGED'))
  const restarting = useRestartStore((s) => s.restarting)

  const davmailHealthQuery = useQuery({
    queryKey: qk.admin.davmailHealth(),
    queryFn: () => api.admin!.davmailHealth(),
    enabled: Boolean(api.admin?.davmailHealth),
    staleTime: 30_000,
    retry: false
  })
  const authDaysLeft = davmailHealthQuery.data?.auth_days_left ?? null
  const authExpiresAt = formatAuthTime(davmailHealthQuery.data?.auth_expires_at, i18n.language)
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
    setStatusState('ready')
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

  const aliveRef = React.useRef(true)
  const loadStatus = React.useCallback((): void => {
    // 调用失败和返回值不合法一样，都按读不到处理。
    void Promise.resolve(invokeIpc(DAVMAIL_MANAGED_IPC.status))
      .catch(() => null)
      .then((next) => {
        if (!aliveRef.current) return
        if (isManagedStatus(next)) applyStatusSnapshot(next)
        else setStatusState('error')
      })
  }, [applyStatusSnapshot])

  React.useEffect(() => {
    let alive = true
    aliveRef.current = true
    loadStatus()
    const unsub = onIpcEvent(DAVMAIL_MANAGED_IPC.progress, (ev) => {
      if (alive && isManagedProgressEvent(ev)) setProgress(ev)
    })
    return () => {
      alive = false
      aliveRef.current = false
      unsub()
    }
  }, [loadStatus])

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
        setDeployError(res?.error ?? { message: t('settings.accounts.davmail.managed.deployFail') })
        // 原因已经写在卡片里的提示框上，这里只报哪个动作失败。
        toastFailure({
          title: t('settings.accounts.davmail.managed.deployFail'),
          error: null,
          t,
          details: res?.error?.detail
        })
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
      }
    } catch (err) {
      setDeployError({
        message: t('settings.accounts.davmail.managed.deployFail'),
        detail: describeError(err, t).details
      })
      toastFailure({ title: t('settings.accounts.davmail.managed.deployFail'), error: err, t })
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
        toastFailure({
          title: t(`settings.accounts.davmail.managed.${action}Fail`),
          error: null,
          t,
          detail: managedErrorText(res?.error),
          details: res?.error?.detail
        })
        return
      }
      if (isManagedStatus(res.status)) {
        applyStatusSnapshot(res.status)
      }
      // 启动、重启之后状态标签会变成「运行中」；停止之后只是标签变灰，单独说一声。
      if (action === 'stop') toastSuccess(t('settings.accounts.davmail.managed.stopOk'))
      void queryClient.invalidateQueries({ queryKey: qk.admin.davmailHealth() })
    } catch (err) {
      toastFailure({ title: t(`settings.accounts.davmail.managed.${action}Fail`), error: err, t })
    } finally {
      setBusyAction(null)
    }
  }

  const handleRestartBackend = async (): Promise<void> => {
    if (!api.services?.restart) return
    if (!(await restartBackendServices(api as Pick<MailApi, 'services'>, t))) return
    void queryClient.invalidateQueries({ queryKey: qk.admin.davmailHealth() })
    void queryClient.invalidateQueries({ queryKey: qk.folder.all() })
  }

  const startManagedAuth = async (): Promise<DavMailReauthStart> => {
    const res = await invokeIpc(DAVMAIL_MANAGED_IPC.authStart, {
      userEmail: userEmail.trim() || undefined
    })
    if (!res.ok) throw new ManagedAuthError(res)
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
      } else if (res.servicesRestarted) {
        useRestartStore.getState().clearRestart()
      }
      void useEnvStore.getState().refresh()
    }
    return res
  }

  const statusText = status?.running
    ? t('settings.accounts.davmail.managed.statusRunning')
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
        {statusState === 'error' ? (
          <div className="flex flex-wrap items-center gap-2">
            <span role="alert" className="text-aux text-fail">
              {t('settings.accounts.davmail.managed.statusUnknown')}
            </span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                setStatusState('loading')
                loadStatus()
              }}
            >
              <RefreshCw size={13} />
              {t('settings.accounts.davmail.managed.recheckAction')}
            </Button>
          </div>
        ) : statusState === 'loading' ? (
          <div role="status" aria-label={t('settings.accounts.davmail.managed.statusLoading')}>
            <Skeleton rows={1} className="w-24 py-1.5" />
          </div>
        ) : (
          <StatusBadge
            running={Boolean(status?.running)}
            installed={Boolean(status?.installed)}
            label={statusText}
            tip={
              status?.running
                ? t('settings.accounts.davmail.managed.statusRunningTip', {
                    imapPort: status.ports?.imapPort ?? 1143,
                    smtpPort: status.ports?.smtpPort ?? 1025
                  })
                : null
            }
          />
        )}
      </div>

      {/* Java 运行环境状态 */}
      {statusState === 'loading' ? (
        <Skeleton rows={1} className="rounded-lg border border-ink-border-soft px-3 py-3" />
      ) : statusState === 'ready' ? (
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
                <label
                  htmlFor="davmail-download-jre"
                  className="text-aux text-ink-fg-1 cursor-pointer"
                >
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
      ) : null}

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
            : t('settings.accounts.davmail.managed.presetOutlookDesc')}{' '}
          <HoverTip
            portal
            text={
              authPreset === 'official_oidc'
                ? t('settings.accounts.davmail.managed.presetOfficialTech')
                : t('settings.accounts.davmail.managed.presetOutlookTech')
            }
          >
            <span
              tabIndex={0}
              className="rounded text-ink-fg-3 underline decoration-dotted underline-offset-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
            >
              {t('settings.accounts.davmail.managed.techDetails')}
            </span>
          </HoverTip>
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
          disabled={(busyAction !== null && busyAction !== 'setup') || statusState !== 'ready'}
          pending={busyAction === 'setup'}
          pendingLabel={t('settings.accounts.davmail.managed.deploying')}
          onClick={() => void handleSetup()}
        >
          {status?.installed
            ? t('settings.accounts.davmail.managed.reconfigureAction')
            : t('settings.accounts.davmail.managed.deployAction')}
        </Button>

        {status?.installed && !status.running ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={busyAction !== null && busyAction !== 'start'}
            pending={busyAction === 'start'}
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
              disabled={busyAction !== null && busyAction !== 'restart'}
              pending={busyAction === 'restart'}
              onClick={() => void handleLifecycle('restart')}
            >
              <RefreshCw size={13} />
              {t('settings.accounts.davmail.managed.restartAction')}
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={busyAction !== null && busyAction !== 'stop'}
              pending={busyAction === 'stop'}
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
          <span className="min-w-0 flex-1">{deployError.message}</span>
          {deployError.detail ? <CopyDetailsButton details={deployError.detail} /> : null}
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
                    >
                      ·{' '}
                      {authExpiresAt ? (
                        <HoverTip portal text={t('admin.davmail.expiresAt', { time: authExpiresAt })}>
                          <span
                            tabIndex={0}
                            className="rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
                          >
                            {authExpiryLabel(t, authDaysLeft)}
                          </span>
                        </HoverTip>
                      ) : (
                        authExpiryLabel(t, authDaysLeft)
                      )}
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
            pending={restarting}
            onClick={() => void handleRestartBackend()}
          >
            {t('settings.accounts.davmail.managed.restartBackendAction')}
          </Button>
        </div>
      ) : null}
    </div>
  )
}
