// Onboarding step 3 sub-blocks: DavMail connection fields and Notion OAuth setup.

import { useCallback, useEffect, useRef, useState } from 'react'

import type { DavMailReauthResult, DavMailReauthStart } from '@shared/api/types'
import { DavMailAuthFlow } from '@shared/components/davmail/DavMailAuthFlow'
import { ManagedAuthError } from '@shared/components/davmail/reauthUi'
import { CopyDetailsButton } from '@shared/components/feedback/QueryErrorState'
import { fetchNotionOauthEnabled } from '@shared/components/settings/custom-ai/shared'
import { Button } from '@shared/components/ui/button'
import { Input } from '@shared/components/ui/input'
import { StatusText } from '@shared/components/ui/StatusText'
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
import { useNotionOauthFlow, type NotionOauthDoneInfo } from '@shared/hooks/useNotionOauthFlow'
import { canInvokeElectronIpc, invokeIpc, onIpcEvent } from '@shared/ipc/client'
import { errorMessage } from '@shared/lib/ipcErrors'
import type {
  NotionDbCandidate,
  NotionOauthErrorCode,
  NotionOauthPhase
} from '@shared/lib/notionOauthContract'
import { notionOauthAvailable } from '@shared/lib/notionOauthIpc'

import { Banner, Field, Icon, moveRadio, radioProps } from '../components'
import type { DetectDavmailResult } from '../ipc'
import {
  DAVMAIL_DEFAULT_CALDAV_PORT,
  DAVMAIL_DEFAULT_HOST,
  DAVMAIL_DEFAULT_IMAP_PORT,
  DAVMAIL_DEFAULT_SMTP_PORT,
  DAVMAIL_EXTERNAL_DEFAULT_CALDAV_PORT,
  type ConfigForm
} from './types'

const AUTH_PRESETS: DavmailAuthPreset[] = ['official_oidc', 'outlook_sim']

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

/* ─── DavMail-specific config fields（内置一键部署 vs 连接外部 DavMail + 首次 OAuth） ─── */
export interface DavmailManagedUiState {
  /** false = 状态还没读到或读失败，下面几项都不可信。 */
  known: boolean
  installed: boolean
  running: boolean
  configMatches: boolean
  authReady: boolean
}

export interface DavmailFieldsProps {
  form: ConfigForm
  set: <K extends keyof ConfigForm>(k: K, v: ConfigForm[K]) => void
  blur: (k: string) => void
  showErr: (k: string) => string | undefined
  pocMode: boolean
  davDetect: DetectDavmailResult | null
  onManagedStateChange?: (state: DavmailManagedUiState) => void
}

export function DavmailFields({
  form,
  set,
  blur,
  showErr,
  pocMode,
  davDetect,
  onManagedStateChange
}: DavmailFieldsProps): React.JSX.Element {
  const [advOpen, setAdvOpen] = useState(false)
  const [oidcOpen, setOidcOpen] = useState(false)
  const [managedStatus, setManagedStatus] = useState<DavmailManagedStatus | null>(null)
  // managedStatus 为 null 时分不清「还没读到」和「读失败」，也不能当成「尚未部署」。
  const [statusFailed, setStatusFailed] = useState(() => !canInvokeElectronIpc())
  const [authPreset, setAuthPreset] = useState<DavmailAuthPreset>('official_oidc')
  const [overridesByPreset, setOverridesByPreset] = useState<
    Record<DavmailAuthPreset, OidcOverrides>
  >({
    official_oidc: { ...EMPTY_OIDC_OVERRIDES },
    outlook_sim: { ...EMPTY_OIDC_OVERRIDES }
  })
  const [downloadJreIfMissing, setDownloadJreIfMissing] = useState(true)
  const [busyAction, setBusyAction] = useState<'setup' | 'start' | null>(null)
  const [progress, setProgress] = useState<DavmailManagedProgressEvent | null>(null)
  const [deployError, setDeployError] = useState<Omit<DavmailManagedError, 'code'> | null>(null)
  const [reauthOpen, setReauthOpen] = useState(false)

  const hydratedRef = useRef(false)
  const managedMode = form.DAVMAIL_MANAGED === true
  const managedModeRef = useRef(managedMode)
  useEffect(() => {
    managedModeRef.current = managedMode
  }, [managedMode])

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

  const targetEmail = normalizeAccountEmail(form.USER_EMAIL)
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
    managedStatus?.config?.configFingerprint ??
    (managedStatus?.config?.authPreset
      ? computeOAuthConfigFingerprint(managedStatus.config)
      : undefined)
  const configMatches = Boolean(
    managedStatus?.installed && deployedFingerprint && deployedFingerprint === targetFingerprint
  )
  const authReady = Boolean(
    managedStatus?.running &&
    targetEmail &&
    configMatches &&
    managedStatus.config?.hasToken &&
    managedStatus.verifiedAccount === targetEmail &&
    managedStatus.verifiedConfigFingerprint === targetFingerprint
  )

  useEffect(() => {
    onManagedStateChange?.({
      known: managedStatus !== null,
      installed: Boolean(managedStatus?.installed),
      running: Boolean(managedStatus?.running),
      configMatches,
      authReady
    })
  }, [authReady, configMatches, managedStatus, onManagedStateChange])

  const syncManagedPorts = useCallback(
    (next: DavmailManagedStatus) => {
      if (!managedModeRef.current && !(next.installed || next.running)) return
      set('DAVMAIL_HOST', next.ports?.host || DAVMAIL_DEFAULT_HOST)
      if (next.ports?.imapPort) set('DAVMAIL_IMAP_PORT', String(next.ports.imapPort))
      if (next.ports?.smtpPort) set('DAVMAIL_SMTP_PORT', String(next.ports.smtpPort))
      if (next.ports?.caldavPort) set('DAVMAIL_CALDAV_PORT', String(next.ports.caldavPort))
    },
    [set]
  )

  const applyManagedStatus = useCallback(
    (next: DavmailManagedStatus, syncPorts = false) => {
      setManagedStatus(next)
      setStatusFailed(false)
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
      if (syncPorts) syncManagedPorts(next)
    },
    [syncManagedPorts]
  )

  const applyManagedStatusRef = useRef(applyManagedStatus)
  useEffect(() => {
    applyManagedStatusRef.current = applyManagedStatus
  }, [applyManagedStatus])

  const aliveRef = useRef(true)
  const loadManagedStatus = useCallback((): void => {
    // 调用失败和返回值不合法一样，都按读不到处理。
    void Promise.resolve(invokeIpc(DAVMAIL_MANAGED_IPC.status))
      .catch(() => null)
      .then((res) => {
        if (!aliveRef.current) return
        if (isManagedStatus(res)) {
          applyManagedStatusRef.current(
            res,
            managedModeRef.current && (res.installed || res.running)
          )
        } else {
          setStatusFailed(true)
        }
      })
  }, [])

  useEffect(() => {
    if (!canInvokeElectronIpc()) return
    let alive = true
    aliveRef.current = true
    loadManagedStatus()
    const unsub = onIpcEvent(DAVMAIL_MANAGED_IPC.progress, (ev) => {
      if (alive && isManagedProgressEvent(ev)) setProgress(ev)
    })
    return () => {
      alive = false
      aliveRef.current = false
      unsub()
    }
  }, [loadManagedStatus])

  const handleSetup = async (): Promise<void> => {
    if (!canInvokeElectronIpc()) return
    setBusyAction('setup')
    setDeployError(null)
    setProgress(null)
    try {
      const res = await invokeIpc(DAVMAIL_MANAGED_IPC.setup, {
        userEmail: (form.USER_EMAIL ?? '').trim() || undefined,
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
        commitToEnv: false
      })
      if (!res?.ok) {
        setDeployError(res?.error ?? { message: '没能部署或启动 DavMail，请重试。' })
        return
      }
      if (isManagedStatus(res.status)) {
        managedModeRef.current = true
        applyManagedStatus(res.status, true)
        const nextReady = Boolean(
          targetEmail &&
          res.status.config?.hasToken &&
          res.status.verifiedAccount === targetEmail &&
          res.status.verifiedConfigFingerprint === targetFingerprint
        )
        if (res.pendingAuth || !nextReady) {
          setReauthOpen(true)
        }
      }
    } catch (err) {
      setDeployError({ message: '没能部署或启动 DavMail，请重试。', detail: errorMessage(err) })
    } finally {
      setBusyAction(null)
    }
  }

  const handleStartManaged = async (): Promise<void> => {
    if (!canInvokeElectronIpc()) return
    setBusyAction('start')
    setDeployError(null)
    try {
      const res = await invokeIpc(DAVMAIL_MANAGED_IPC.start)
      if (!res?.ok) {
        setDeployError(res?.error ?? { message: '没能启动 DavMail，请重试。' })
        return
      }
      if (isManagedStatus(res.status)) {
        applyManagedStatus(res.status, managedMode)
      }
    } catch (err) {
      setDeployError({ message: '没能启动 DavMail，请重试。', detail: errorMessage(err) })
    } finally {
      setBusyAction(null)
    }
  }

  const startManagedAuth = async (): Promise<DavMailReauthStart> => {
    const res = await invokeIpc(DAVMAIL_MANAGED_IPC.authStart, {
      userEmail: (form.USER_EMAIL ?? '').trim() || undefined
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
      userEmail: (form.USER_EMAIL ?? '').trim() || undefined
    })
    if (res?.ok && isManagedStatus(res.status)) {
      applyManagedStatus(res.status, true)
    }
    return res
  }

  const handleSwitchMode = (useManaged: boolean): void => {
    set('DAVMAIL_MANAGED', useManaged)
    if (useManaged) {
      if (managedStatus && (managedStatus.installed || managedStatus.running)) {
        managedModeRef.current = true
        syncManagedPorts(managedStatus)
      } else if (!form.DAVMAIL_CALDAV_PORT) {
        set('DAVMAIL_CALDAV_PORT', DAVMAIL_DEFAULT_CALDAV_PORT)
      }
      return
    }
    managedModeRef.current = false
    const externalCaldav =
      davDetect?.detected?.caldavPort != null ? String(davDetect.detected.caldavPort) : undefined
    if (
      !form.DAVMAIL_CALDAV_PORT ||
      form.DAVMAIL_CALDAV_PORT === DAVMAIL_DEFAULT_CALDAV_PORT ||
      (managedStatus?.ports?.caldavPort &&
        form.DAVMAIL_CALDAV_PORT === String(managedStatus.ports.caldavPort))
    ) {
      set('DAVMAIL_CALDAV_PORT', externalCaldav)
    }
    if (davDetect) {
      if (davDetect.detected?.imapPort != null || davDetect.imapReachable) {
        set('DAVMAIL_IMAP_PORT', String(davDetect.detected?.imapPort ?? davDetect.imapPort))
      }
      if (davDetect.detected?.smtpPort != null || davDetect.smtpReachable) {
        set('DAVMAIL_SMTP_PORT', String(davDetect.detected?.smtpPort ?? davDetect.smtpPort))
      }
    }
  }

  const managedErr = showErr('DAVMAIL_MANAGED_DEPLOY') ?? showErr('DAVMAIL_MANAGED_AUTH')
  // 已部署、设置没改、只是没启动：该点的是「启动」，不是重新部署。
  const onlyNeedsStart = Boolean(
    managedStatus?.installed && !managedStatus.running && configMatches
  )
  const host = davDetect?.host ?? DAVMAIL_DEFAULT_HOST
  const imapPort = davDetect?.imapPort ?? Number(DAVMAIL_DEFAULT_IMAP_PORT)
  const smtpPort = davDetect?.smtpPort ?? Number(DAVMAIL_DEFAULT_SMTP_PORT)

  return (
    <>
      <Field label="部署方式" icon="server">
        <div
          role="radiogroup"
          aria-label="部署方式"
          onKeyDown={(e) => moveRadio(e, [true, false], managedMode, handleSwitchMode)}
          className="grid grid-cols-1 gap-2 sm:grid-cols-2"
        >
          <button
            {...radioProps(managedMode)}
            onClick={() => handleSwitchMode(true)}
            className={`opt-card ${managedMode ? 'on' : ''}`}
          >
            <div className="flex items-start gap-2.5">
              <span className="opt-radio mt-0.5" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-body font-semibold text-ink-fg">内置一键部署</span>
                  <StatusText>推荐</StatusText>
                </div>
                <div className="text-aux text-ink-fg-2 mt-1 leading-snug">
                  由 MailAgent 安装和管理 DavMail 7.1.0，装好后按提示登录账号。
                </div>
              </div>
            </div>
          </button>

          <button
            {...radioProps(!managedMode)}
            onClick={() => handleSwitchMode(false)}
            className={`opt-card ${!managedMode ? 'on' : ''}`}
          >
            <div className="flex items-start gap-2.5">
              <span className="opt-radio mt-0.5" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-body font-semibold text-ink-fg">连接已有外部 DavMail</span>
                </div>
                <div className="text-aux text-ink-fg-2 mt-1 leading-snug">
                  你已经自己运行了 DavMail，需要手动填写端口和密钥。
                </div>
              </div>
            </div>
          </button>
        </div>
      </Field>

      <Field
        label="用户邮箱"
        icon="mail"
        required
        error={showErr('USER_EMAIL')}
        hint="登录 DavMail 和 Microsoft 365 都用这个地址"
      >
        <Input
          data-field="USER_EMAIL"
          className={showErr('USER_EMAIL') ? 'border-fail/70' : undefined}
          placeholder="you@company.com"
          value={form.USER_EMAIL ?? ''}
          onChange={(e) => set('USER_EMAIL', e.target.value)}
          onBlur={() => blur('USER_EMAIL')}
        />
      </Field>

      {managedMode ? (
        <div className="space-y-4 border-t border-[color:var(--row-divider)] pt-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-body font-semibold text-ink-fg">部署 DavMail 并登录</div>
            {managedStatus === null ? (
              <div role="status" className="flex items-center gap-2.5">
                <span className="text-aux text-ink-fg-2">
                  {statusFailed ? '检测失败，读不到 DavMail 的状态' : '正在检测…'}
                </span>
                {statusFailed ? (
                  <Button
                    type="button"
                    data-field="DAVMAIL_MANAGED_DEPLOY"
                    variant="secondary"
                    onClick={() => {
                      setStatusFailed(false)
                      loadManagedStatus()
                    }}
                  >
                    <Icon name="refresh" />
                    重新检测
                  </Button>
                ) : null}
              </div>
            ) : (
              <StatusText
                title={
                  managedStatus.running
                    ? `本机地址 127.0.0.1，收信端口 ${managedStatus.ports?.imapPort ?? 1143}，发信端口 ${managedStatus.ports?.smtpPort ?? 1025}`
                    : undefined
                }
              >
                {managedStatus.running
                  ? '运行中'
                  : managedStatus.installed
                    ? '已部署（未运行）'
                    : '未部署'}
              </StatusText>
            )}
          </div>

          {/* Graph 接入方式选择 */}
          <div className="space-y-2">
            <div className="text-aux font-medium text-ink-fg-1">Microsoft 365 接入方式</div>
            <div
              role="radiogroup"
              aria-label="Microsoft 365 接入方式"
              onKeyDown={(e) => moveRadio(e, AUTH_PRESETS, authPreset, setAuthPreset)}
              className="grid grid-cols-1 gap-2 sm:grid-cols-2"
            >
              <button
                {...radioProps(authPreset === 'official_oidc')}
                onClick={() => setAuthPreset('official_oidc')}
                className={`opt-card ${authPreset === 'official_oidc' ? 'on' : ''}`}
              >
                <div className="flex items-start gap-2">
                  <span className="opt-radio mt-0.5" />
                  <div className="min-w-0">
                    <div className="text-body font-medium text-ink-fg">官方 Microsoft 365 接入</div>
                    <div className="text-aux text-ink-fg-2 mt-0.5 leading-snug">
                      使用微软正式开放的接口。公司可能要求 IT 管理员先批准。
                    </div>
                  </div>
                </div>
              </button>

              <button
                {...radioProps(authPreset === 'outlook_sim')}
                onClick={() => setAuthPreset('outlook_sim')}
                className={`opt-card ${authPreset === 'outlook_sim' ? 'on' : ''}`}
              >
                <div className="flex items-start gap-2">
                  <span className="opt-radio mt-0.5" />
                  <div className="min-w-0">
                    <div className="text-body font-medium text-ink-fg">
                      Outlook 桌面模拟（免 IT 审批）
                    </div>
                    <div className="text-aux text-ink-fg-2 mt-0.5 leading-snug">
                      不需要管理员批准，但可能不符合公司的 IT 规定，只适合个人试用。
                    </div>
                  </div>
                </div>
              </button>
            </div>
          </div>

          {authPreset === 'official_oidc' ? (
            <div>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="-ml-2.5"
                aria-expanded={oidcOpen}
                onClick={() => setOidcOpen(!oidcOpen)}
              >
                <Icon name="chevron" className={oidcOpen ? 'rotate-90' : undefined} />
                {oidcOpen
                  ? '收起 Entra ID 自定义参数'
                  : 'Entra ID 自定义参数（可选，留空即用官方默认）'}
              </Button>
              {oidcOpen ? (
                <div className="grid grid-cols-1 gap-2.5 mt-3 sm:grid-cols-2">
                  <Field label="Client ID（可选）">
                    <Input
                      className="font-mono"
                      placeholder={`默认 ${DAVMAIL_OFFICIAL_CLIENT_ID}`}
                      value={officialOidc.clientId}
                      onChange={(e) => updateOfficialField('clientId', e.target.value)}
                      spellCheck={false}
                    />
                  </Field>
                  <Field label="Tenant ID（可选）">
                    <Input
                      className="font-mono"
                      placeholder="common（或企业租户 ID）"
                      value={officialOidc.tenantId}
                      onChange={(e) => updateOfficialField('tenantId', e.target.value)}
                      spellCheck={false}
                    />
                  </Field>
                  <Field label="Redirect URI（可选）">
                    <Input
                      className="font-mono"
                      placeholder={DAVMAIL_NATIVE_REDIRECT_URI}
                      value={officialOidc.redirectUri}
                      onChange={(e) => updateOfficialField('redirectUri', e.target.value)}
                      spellCheck={false}
                    />
                  </Field>
                  <Field label="Scope（可选）">
                    <Input
                      className="font-mono"
                      placeholder="留空按默认 Graph 权限申请"
                      value={officialOidc.scope}
                      onChange={(e) => updateOfficialField('scope', e.target.value)}
                      spellCheck={false}
                    />
                  </Field>
                </div>
              ) : null}
            </div>
          ) : null}

          {/* Java 运行时 */}
          {managedStatus === null ? null : managedStatus.java?.found ? (
            <Banner kind="info" icon="check">
              Java 运行环境已就绪：
              {managedStatus.java.version ?? String(managedStatus.java.major ?? '')}（
              {managedStatus.java.source === 'managed'
                ? 'MailAgent 下载的版本'
                : '这台电脑上已有的版本'}
              ）
            </Banner>
          ) : (
            <Banner kind="warn" icon="alert">
              <div className="flex items-center justify-between gap-3">
                <div className="text-aux text-ink-fg-1 leading-snug">
                  这台电脑上没有 Java 11 或更高版本。打开右侧开关，部署时会自动下载一份给 DavMail
                  单独使用。
                </div>
                <Switch
                  aria-label="自动下载 Java"
                  checked={downloadJreIfMissing}
                  onCheckedChange={setDownloadJreIfMissing}
                />
              </div>
            </Banner>
          )}

          <div className="flex flex-wrap items-center gap-2.5">
            <Button
              type="button"
              variant="secondary"
              data-field={
                onlyNeedsStart || managedStatus === null ? undefined : 'DAVMAIL_MANAGED_DEPLOY'
              }
              disabled={busyAction !== null || managedStatus === null}
              onClick={() => void handleSetup()}
            >
              <Icon name={busyAction === 'setup' ? 'loader' : 'download'} />
              {busyAction === 'setup'
                ? '正在部署并启动…'
                : managedStatus?.installed
                  ? '重新配置并重启'
                  : '一键部署并启动 DavMail'}
            </Button>

            {managedStatus?.installed && !managedStatus.running ? (
              <Button
                type="button"
                data-field={onlyNeedsStart ? 'DAVMAIL_MANAGED_DEPLOY' : undefined}
                variant="secondary"
                disabled={busyAction !== null}
                onClick={() => void handleStartManaged()}
              >
                {busyAction === 'start' ? <Icon name="loader" /> : null}
                启动内置 DavMail
              </Button>
            ) : null}
          </div>

          {busyAction === 'setup' && progress ? (
            <Banner kind="info" icon="refresh">
              {progress.message}
            </Banner>
          ) : null}

          {deployError ? (
            <Banner kind="fail">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span role="alert">{deployError.message}</span>
                {deployError.detail ? <CopyDetailsButton details={deployError.detail} /> : null}
              </div>
            </Banner>
          ) : null}

          {managedStatus?.running ? (
            <div data-field="DAVMAIL_MANAGED_AUTH" className="pt-1 space-y-2.5">
              {!configMatches ? (
                <Banner kind="warn" icon="alert">
                  接入设置已修改。请先点上方「重新配置并重启」，再登录授权。
                </Banner>
              ) : authReady && !reauthOpen ? (
                <Banner kind="info" icon="check">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-aux">
                    <span>已完成 Microsoft 365 授权，可以点下方「开始同步」继续。</span>
                    <Button
                      type="button"
                      variant="link"
                      className="h-auto p-0"
                      onClick={() => setReauthOpen(true)}
                    >
                      重新授权 / 切换账号
                    </Button>
                  </div>
                </Banner>
              ) : (
                <DavMailAuthFlow
                  variant="inline"
                  mode={authReady ? 'reauth' : 'initial'}
                  inputId="onboarding-davmail-auth-callback"
                  startAuth={startManagedAuth}
                  completeAuth={completeManagedAuth}
                  onSuccess={() => {
                    setReauthOpen(false)
                    void Promise.resolve(invokeIpc(DAVMAIL_MANAGED_IPC.status))
                      .then((next) => {
                        if (isManagedStatus(next)) applyManagedStatus(next, true)
                      })
                      .catch(() => undefined)
                  }}
                />
              )}
            </div>
          ) : (
            <div className="text-aux text-ink-fg-2">
              DavMail 启动后，会在这里提示你登录 Microsoft 365。
            </div>
          )}
          {managedErr && (
            <div className="fld-err" role="alert">
              <Icon name="alert" size={13} /> {managedErr}
            </div>
          )}
        </div>
      ) : (
        <>
          {/* 外部 DavMail 探测状态 */}
          {davDetect === null ? (
            <div className="flex h-8 items-center gap-2 text-aux text-ink-fg-2">
              <Icon name="loader" size={14} /> 正在检测外部 DavMail…
            </div>
          ) : davDetect.imapReachable && davDetect.smtpReachable ? (
            <Banner kind="info" icon="check">
              已检测到外部 DavMail（地址 {host}，收信端口 {imapPort}，发信端口 {smtpPort}）。
            </Banner>
          ) : (
            <Banner kind="warn" icon="alert">
              <div className="font-semibold text-aux mb-0.5">
                {davDetect.imapReachable || davDetect.smtpReachable
                  ? '外部 DavMail 只有部分端口能连上'
                  : '没有检测到外部 DavMail'}
              </div>
              <div className="text-aux text-ink-fg-1">
                地址 {host}：收信端口 {imapPort} {davDetect.imapReachable ? '能连上' : '连不上'}
                ，发信端口 {smtpPort} {davDetect.smtpReachable ? '能连上' : '连不上'}
                。请确认 DavMail 已经启动；不想手动配置，可以在上方改选「内置一键部署」。
              </div>
            </Banner>
          )}

          <Field label="认证方式" icon="key">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="text-body text-ink-fg">使用内置共享密钥</div>
                <div className="text-aux text-ink-fg-2 mt-0.5">
                  外部 DavMail 用的是 MailAgent
                  内置的共享密钥时保持开启；如果你给它配置了自己的加密密钥，请关闭，并在下方填入同一个密钥。
                </div>
              </div>
              <Switch
                aria-label="使用内置共享密钥"
                checked={pocMode}
                onCheckedChange={(v) => set('DAVMAIL_POC_MODE', v)}
              />
            </div>
          </Field>

          {!pocMode && (
            <Field
              label="加密密钥"
              icon="lock"
              required
              error={showErr('DAVMAIL_POC_CIPHER_KEY')}
              hint="和外部 DavMail 里配置的加密密钥保持一致，只保存在这台电脑上"
            >
              <Input
                data-field="DAVMAIL_POC_CIPHER_KEY"
                className={showErr('DAVMAIL_POC_CIPHER_KEY') ? 'border-fail/70' : undefined}
                placeholder="填入加密密钥"
                value={form.DAVMAIL_POC_CIPHER_KEY ?? ''}
                onChange={(e) => set('DAVMAIL_POC_CIPHER_KEY', e.target.value)}
                onBlur={() => blur('DAVMAIL_POC_CIPHER_KEY')}
                type="password"
                autoComplete="off"
              />
            </Field>
          )}

          {/* 高级: host / port (默认 127.0.0.1 / 1143 / 1025, 可被 detect 预填覆盖)。 */}
          <div>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="-ml-2.5"
              aria-expanded={advOpen}
              onClick={() => setAdvOpen(!advOpen)}
            >
              <Icon name="chevron" className={advOpen ? 'rotate-90' : undefined} />
              {advOpen ? '收起高级连接设置' : '高级连接设置（地址和端口）'}
            </Button>
            {advOpen && (
              <div className="flex flex-col gap-3 mt-3 step-enter">
                <Field label="DavMail 地址" icon="server">
                  <Input
                    className="font-mono"
                    placeholder={DAVMAIL_DEFAULT_HOST}
                    value={form.DAVMAIL_HOST ?? ''}
                    onChange={(e) => set('DAVMAIL_HOST', e.target.value)}
                  />
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="收信端口（IMAP）" icon="server">
                    <Input
                      className="tabular-nums"
                      placeholder={DAVMAIL_DEFAULT_IMAP_PORT}
                      value={form.DAVMAIL_IMAP_PORT ?? ''}
                      onChange={(e) => set('DAVMAIL_IMAP_PORT', e.target.value)}
                    />
                  </Field>
                  <Field label="发信端口（SMTP）" icon="server">
                    <Input
                      className="tabular-nums"
                      placeholder={DAVMAIL_DEFAULT_SMTP_PORT}
                      value={form.DAVMAIL_SMTP_PORT ?? ''}
                      onChange={(e) => set('DAVMAIL_SMTP_PORT', e.target.value)}
                    />
                  </Field>
                </div>
                <Field label="日历端口（CalDAV）" icon="calendar">
                  <Input
                    className="tabular-nums"
                    placeholder={DAVMAIL_EXTERNAL_DEFAULT_CALDAV_PORT}
                    value={form.DAVMAIL_CALDAV_PORT ?? ''}
                    onChange={(e) => set('DAVMAIL_CALDAV_PORT', e.target.value)}
                  />
                </Field>
              </div>
            )}
          </div>
        </>
      )}
    </>
  )
}

/* ─── Notion 授权块 (task 08-20 Notion OAuth) ─────────────────────────────────
   「连接 Notion」→ 系统浏览器完成授权 → main 直接把 token / 两个库 ID / workspace
   原子写进 .env。🔴 renderer 全程见不到 token, 所以授权成功后**不回填**下面的手填
   字段, 而是把它们收起来 (想手填可点「改为手动填写」展开) —— 空着的输入框看起来像
   没配, 回填掩码则会在提交时把真 token 覆盖掉, 两者都不行。

   flag (MAILAGENT_NOTION_OAUTH) 关 / 非 Electron 环境 → 整块不渲染, 手填路径原样。
   注: 同本文件既有约定, onboarding 是 Chinese-only 原型 (无 i18n)。 */

const NOTION_OAUTH_PHASE_TEXT: Record<NotionOauthPhase, string> = {
  waiting_callback: '已在浏览器打开 Notion 授权页，请在那里完成授权。',
  exchanging: '正在完成授权…',
  discovering: '正在识别邮件库与日历库…',
  need_selection: '请在下面选择要使用的数据库。',
  writing: '正在写入配置…',
  done: '授权完成。',
  error: '授权未完成。'
}

/** 错误码 → 用户能据此行动的一句话。向导里手填字段就在下面, 故兜底文案明确指路。 */
function notionOauthErrorText(code: NotionOauthErrorCode | null): string {
  switch (code) {
    case 'denied':
    case 'cancelled':
      return '授权已取消，原有配置未改动。'
    case 'timeout':
      return '5 分钟内没有完成授权，本次已取消。'
    case 'port_unavailable':
      return '这台电脑的 9280 和 9281 端口都被占用，收不到 Notion 的授权结果。关掉占用这两个端口的程序后重试。'
    case 'discovery_failed':
    case 'no_databases_found':
      return '没能在已授权的内容里找到数据库。重新授权时请选择复制模板，或勾选包含邮件库、日历库的页面。'
    case 'selection_invalid':
      return '所选数据库不可用（可能已被改动或不再可见），请重新选择。'
    case 'rate_limited':
      return '短时间内尝试次数过多，请等一分钟再试。'
    case 'env_write_failed':
      return '配置写入失败，原有配置未改动。'
    default:
      return '授权失败，原有配置未改动。可以重试，或在下面手动填写。'
  }
}

/** 候选在某个角色下是否可选 + 不可选的原因 (下拉里直接说清楚, 不让用户猜)。 */
function notionCandidateLabel(c: NotionDbCandidate, role: 'email' | 'calendar'): string {
  const title = c.title || '（未命名）'
  if (c.role === role && c.valid) {
    return c.warnings.length > 0 ? `${title} — 缺少可选字段：${c.warnings.join('、')}` : title
  }
  if (c.role !== role) return `${title} — 不是这一类的库`
  if (c.missing.length > 0) return `${title} — 缺少必需字段：${c.missing.join('、')}`
  return `${title} — 无法识别用途`
}

export interface NotionAuthBlockProps {
  connected: NotionOauthDoneInfo | null
  onConnected: (info: NotionOauthDoneInfo) => void
  /** 平台不支持日历时不出日历下拉（与手填区一致）。 */
  calendarVisible: boolean
}

/** 「使用所选数据库」点不了时的原因；能点时为 null。日历库选填。 */
function notionSelectionBlocker(emailId: string, calendarId: string): string | null {
  if (emailId === '') return '还没选邮件库'
  if (calendarId !== '' && calendarId === emailId) return '邮件库和日历库选了同一个库'
  return null
}

export function NotionAuthBlock({
  connected,
  onConnected,
  calendarVisible
}: NotionAuthBlockProps): React.JSX.Element | null {
  // null = flag 还没问出来 (先不渲染, 免得按钮闪现后消失)。serve-api 此时通常还没起,
  // fetch 失败 → default-ON → true。
  const [enabled, setEnabled] = useState<boolean | null>(() =>
    notionOauthAvailable() ? null : false
  )
  const [emailId, setEmailId] = useState('')
  const [calendarId, setCalendarId] = useState('')
  const flow = useNotionOauthFlow({ onWritten: onConnected })

  useEffect(() => {
    if (!notionOauthAvailable()) return
    let alive = true
    void fetchNotionOauthEnabled()
      .then((v) => {
        if (alive) setEnabled(v)
      })
      .catch(() => {
        if (alive) setEnabled(true)
      })
    return () => {
      alive = false
    }
  }, [])

  if (enabled !== true) return null

  const busy = flow.busy || (flow.phase !== null && flow.phase !== 'error' && flow.phase !== 'done')
  const candidates = flow.candidates ?? []
  const blocker = notionSelectionBlocker(emailId, calendarId)
  const canSubmit = blocker === null && !flow.busy

  if (connected) {
    return (
      <Banner icon="check">
        <div className="font-semibold text-aux mb-0.5">
          已连接 Notion{connected.workspaceName ? ` · ${connected.workspaceName}` : ''}
        </div>
        <div className="text-aux text-ink-fg-1">
          {connected.calendarDbTitle === null
            ? `邮件库「${connected.emailDbTitle || '未命名'}」已自动写入配置，不用再手动填写。会议邀请暂不写入 Notion，之后可以在设置里补上日历库。`
            : `邮件库「${connected.emailDbTitle || '未命名'}」、日历库「${connected.calendarDbTitle || '未命名'}」已自动写入配置，不用再手动填写。`}
        </div>
      </Banner>
    )
  }

  return (
    <Field
      label="连接 Notion（推荐）"
      icon="plug"
      hint="在浏览器里完成授权，可以顺便复制官方模板。密钥和数据库 ID 会自动填好。也可以跳过，在下面手动填写。"
    >
      <div className="flex flex-col gap-2.5">
        <div className="flex gap-2">
          <Button type="button" variant="secondary" onClick={flow.start} disabled={busy}>
            <Icon name={busy ? 'loader' : 'external'} />
            {busy ? '授权进行中…' : '连接 Notion'}
          </Button>
          {busy && (
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                setEmailId('')
                setCalendarId('')
                flow.cancel()
              }}
            >
              取消
            </Button>
          )}
        </div>

        {flow.phase !== null && flow.phase !== 'done' && (
          <Banner kind={flow.phase === 'error' ? 'fail' : 'info'}>
            <div className="text-aux text-ink-fg-1">
              {flow.phase === 'error'
                ? notionOauthErrorText(flow.errorCode)
                : NOTION_OAUTH_PHASE_TEXT[flow.phase]}
            </div>
          </Banner>
        )}

        {flow.phase === 'need_selection' && (
          <div className="flex flex-col gap-2">
            <div className="selwrap">
              <select
                className="fld input-surface"
                aria-label="邮件库"
                value={emailId}
                onChange={(e) => setEmailId(e.target.value)}
              >
                <option value="" disabled>
                  选择邮件库
                </option>
                {candidates.map((c) => (
                  <option key={c.id} value={c.id} disabled={!(c.role === 'email' && c.valid)}>
                    {notionCandidateLabel(c, 'email')}
                  </option>
                ))}
              </select>
            </div>
            {calendarVisible && (
              <div className="selwrap">
                <select
                  className="fld input-surface"
                  aria-label="日历库"
                  value={calendarId}
                  onChange={(e) => setCalendarId(e.target.value)}
                >
                  <option value="">暂不写入日历</option>
                  {candidates.map((c) => (
                    <option key={c.id} value={c.id} disabled={!(c.role === 'calendar' && c.valid)}>
                      {notionCandidateLabel(c, 'calendar')}
                    </option>
                  ))}
                </select>
              </div>
            )}
            <div className="flex items-center gap-2.5">
              <Button
                type="button"
                variant="secondary"
                disabled={!canSubmit}
                onClick={() => flow.submitSelection(emailId, calendarVisible ? calendarId : '')}
              >
                使用所选数据库
              </Button>
              {blocker !== null && <span className="text-aux text-ink-fg-2">{blocker}</span>}
            </div>
          </div>
        )}
      </div>
    </Field>
  )
}
