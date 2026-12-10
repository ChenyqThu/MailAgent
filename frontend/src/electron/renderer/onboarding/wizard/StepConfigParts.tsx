// Onboarding step 3 sub-blocks: DavMail connection fields and Notion OAuth setup.

import { useCallback, useEffect, useRef, useState } from 'react'

import type { DavMailReauthResult, DavMailReauthStart } from '@shared/api/types'
import { DavMailAuthFlow } from '@shared/components/davmail/DavMailAuthFlow'
import { fetchNotionOauthEnabled } from '@shared/components/settings/custom-ai/shared'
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
import { useNotionOauthFlow, type NotionOauthDoneInfo } from '@shared/hooks/useNotionOauthFlow'
import { canInvokeElectronIpc, invokeIpc, onIpcEvent } from '@shared/ipc/client'
import { errorMessage } from '@shared/lib/ipcErrors'
import type {
  NotionDbCandidate,
  NotionOauthErrorCode,
  NotionOauthPhase
} from '@shared/lib/notionOauthContract'
import { notionOauthAvailable } from '@shared/lib/notionOauthIpc'

import { Banner, Field, Icon, Toggle } from '../components'
import type { DetectDavmailResult } from '../ipc'
import {
  DAVMAIL_DEFAULT_CALDAV_PORT,
  DAVMAIL_DEFAULT_HOST,
  DAVMAIL_DEFAULT_IMAP_PORT,
  DAVMAIL_DEFAULT_SMTP_PORT,
  DAVMAIL_EXTERNAL_DEFAULT_CALDAV_PORT,
  type ConfigForm
} from './types'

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
  const [deployError, setDeployError] = useState<string | null>(null)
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
      running: Boolean(managedStatus?.running),
      configMatches,
      authReady
    })
  }, [authReady, configMatches, managedStatus?.running, onManagedStateChange])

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

  useEffect(() => {
    if (!canInvokeElectronIpc()) return
    let alive = true
    void Promise.resolve(invokeIpc(DAVMAIL_MANAGED_IPC.status))
      .then((res) => {
        if (alive && isManagedStatus(res)) {
          applyManagedStatusRef.current(res, managedModeRef.current && (res.installed || res.running))
        }
      })
      .catch(() => undefined)
    const unsub = onIpcEvent(DAVMAIL_MANAGED_IPC.progress, (ev) => {
      if (alive && isManagedProgressEvent(ev)) setProgress(ev)
    })
    return () => {
      alive = false
      unsub()
    }
  }, [])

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
        setDeployError(res?.error?.message ?? '内置 DavMail 部署或启动失败')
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
      setDeployError(errorMessage(err))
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
        setDeployError(res?.error?.message ?? '内置 DavMail 启动失败')
        return
      }
      if (isManagedStatus(res.status)) {
        applyManagedStatus(res.status, managedMode)
      }
    } catch (err) {
      setDeployError(errorMessage(err))
    } finally {
      setBusyAction(null)
    }
  }

  const startManagedAuth = async (): Promise<DavMailReauthStart> => {
    const res = await invokeIpc(DAVMAIL_MANAGED_IPC.authStart, {
      userEmail: (form.USER_EMAIL ?? '').trim() || undefined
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

  const host = davDetect?.host ?? DAVMAIL_DEFAULT_HOST
  const imapPort = davDetect?.imapPort ?? Number(DAVMAIL_DEFAULT_IMAP_PORT)
  const smtpPort = davDetect?.smtpPort ?? Number(DAVMAIL_DEFAULT_SMTP_PORT)

  return (
    <>
      <Field label="部署方式" icon="server">
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <button
            type="button"
            className={`opt-card ${managedMode ? 'on' : ''}`}
            onClick={() => handleSwitchMode(true)}
          >
            <div className="flex items-start gap-2.5">
              <span className="opt-radio mt-0.5" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[14px] font-semibold text-ink-fg">内置一键部署</span>
                  <span className="pill pill-ok">推荐</span>
                </div>
                <div className="text-[13px] text-ink-fg-2 mt-1 leading-snug">
                  由 MailAgent 托管官方 DavMail 7.1.0，自动配置 O365Graph 并引导完成授权。
                </div>
              </div>
            </div>
          </button>

          <button
            type="button"
            className={`opt-card ${!managedMode ? 'on' : ''}`}
            onClick={() => handleSwitchMode(false)}
          >
            <div className="flex items-start gap-2.5">
              <span className="opt-radio mt-0.5" />
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span className="text-[14px] font-semibold text-ink-fg">连接已有外部 DavMail</span>
                </div>
                <div className="text-[13px] text-ink-fg-2 mt-1 leading-snug">
                  你已在本机或 PM2 单独启动 DavMail，手动配置端口与密钥。
                </div>
              </div>
            </div>
          </button>
        </div>
      </Field>

      <Field
        label="邮箱账户 (EWS/Graph IMAP 登录名)"
        icon="mail"
        required
        error={showErr('USER_EMAIL')}
        hint="DavMail 用它作为 IMAP/SMTP 登录名与 Microsoft 365 授权账号 (= USER_EMAIL)"
      >
        <input
          className={`fld ${showErr('USER_EMAIL') ? 'err' : ''}`}
          placeholder="you@company.com"
          value={form.USER_EMAIL ?? ''}
          onChange={(e) => set('USER_EMAIL', e.target.value)}
          onBlur={() => blur('USER_EMAIL')}
        />
      </Field>

      {managedMode ? (
        <div className="ds-card p-4 space-y-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-[14px] font-semibold text-ink-fg">
              内置 DavMail 7.1.0（O365Graph）一键部署与授权
            </div>
            <span className={`pill ${managedStatus?.running ? 'pill-ok' : 'pill-warn'}`}>
              {managedStatus?.running
                ? `运行中 · IMAP ${managedStatus.ports?.imapPort ?? 1143} / SMTP ${managedStatus.ports?.smtpPort ?? 1025}`
                : managedStatus?.installed
                  ? '已部署，未启动'
                  : '尚未部署'}
            </span>
          </div>

          {/* Graph 接入方式选择 */}
          <div className="space-y-2">
            <div className="text-[13px] font-medium text-ink-fg-1">Microsoft 365 Graph 接入模式</div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
              <button
                type="button"
                className={`opt-card ${authPreset === 'official_oidc' ? 'on' : ''}`}
                onClick={() => setAuthPreset('official_oidc')}
              >
                <div className="flex items-start gap-2">
                  <span className="opt-radio mt-0.5" />
                  <div className="min-w-0">
                    <div className="text-[13.5px] font-medium text-ink-fg">
                      官方 Microsoft 365 Graph（OIDC）
                    </div>
                    <div className="text-[13px] text-ink-fg-2 mt-0.5 leading-snug">
                      支持填公司自建 Entra ID 应用或使用 DavMail 官方默认 Graph OIDC 客户端。
                    </div>
                  </div>
                </div>
              </button>

              <button
                type="button"
                className={`opt-card ${authPreset === 'outlook_sim' ? 'on' : ''}`}
                onClick={() => setAuthPreset('outlook_sim')}
              >
                <div className="flex items-start gap-2">
                  <span className="opt-radio mt-0.5" />
                  <div className="min-w-0">
                    <div className="text-[13.5px] font-medium text-ink-fg">
                      Outlook 桌面模拟（免 IT 审批）
                    </div>
                    <div className="text-[13px] text-ink-fg-2 mt-0.5 leading-snug">
                      模拟桌面 Outlook 接入 Microsoft Graph，无需管理员审批，适合个人评估。
                    </div>
                  </div>
                </div>
              </button>
            </div>
          </div>

          {authPreset === 'official_oidc' ? (
            <div>
              <button
                type="button"
                className="flex items-center gap-1.5 text-[13px] text-ink-fg-2 hover:text-ink-fg transition"
                onClick={() => setOidcOpen(!oidcOpen)}
              >
                <Icon name={oidcOpen ? 'x' : 'settings'} size={13} />{' '}
                {oidcOpen
                  ? '收起 Entra ID 自定义参数'
                  : 'Entra ID 自定义参数（可选，留空即用官方默认）'}
              </button>
              {oidcOpen ? (
                <div className="grid grid-cols-1 gap-2.5 mt-3 sm:grid-cols-2">
                  <Field label="Client ID（可选）">
                    <input
                      className="fld mono"
                      placeholder={`默认 ${DAVMAIL_OFFICIAL_CLIENT_ID}`}
                      value={officialOidc.clientId}
                      onChange={(e) => updateOfficialField('clientId', e.target.value)}
                      spellCheck={false}
                    />
                  </Field>
                  <Field label="Tenant ID（可选）">
                    <input
                      className="fld mono"
                      placeholder="common（或企业租户 ID）"
                      value={officialOidc.tenantId}
                      onChange={(e) => updateOfficialField('tenantId', e.target.value)}
                      spellCheck={false}
                    />
                  </Field>
                  <Field label="Redirect URI（可选）">
                    <input
                      className="fld mono"
                      placeholder={DAVMAIL_NATIVE_REDIRECT_URI}
                      value={officialOidc.redirectUri}
                      onChange={(e) => updateOfficialField('redirectUri', e.target.value)}
                      spellCheck={false}
                    />
                  </Field>
                  <Field label="Scope（可选）">
                    <input
                      className="fld mono"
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
          {managedStatus?.java?.found ? (
            <Banner kind="info" icon="check">
              Java 运行环境已就绪：{managedStatus.java.version ?? String(managedStatus.java.major ?? '')}
              （{managedStatus.java.source === 'managed' ? '内置便携 JRE' : '本机系统 Java'}）
            </Banner>
          ) : (
            <Banner kind="warn" icon="alert">
              <div className="flex items-center justify-between gap-3">
                <div className="text-[13px] text-ink-fg-1 leading-snug">
                  未检测到系统 Java 11+；开启右侧开关可在部署时自动下载便携版 Temurin JRE 21。
                </div>
                <Toggle
                  aria-label="自动下载便携版 Java"
                  on={downloadJreIfMissing}
                  onChange={setDownloadJreIfMissing}
                />
              </div>
            </Banner>
          )}

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              className="btn-primary"
              disabled={busyAction !== null || !canInvokeElectronIpc()}
              onClick={() => void handleSetup()}
            >
              <Icon
                name={busyAction === 'setup' ? 'refresh' : 'download'}
                size={14}
                cls={busyAction === 'setup' ? 'spin' : undefined}
              />
              {busyAction === 'setup'
                ? '正在部署并启动…'
                : managedStatus?.installed
                  ? '重新配置并重启'
                  : '一键部署并启动 DavMail'}
            </button>

            {managedStatus?.installed && !managedStatus.running ? (
              <button
                type="button"
                className="btn-sec"
                disabled={busyAction !== null}
                onClick={() => void handleStartManaged()}
              >
                {busyAction === 'start' ? <Icon name="refresh" size={14} cls="spin" /> : null}
                启动内置 DavMail
              </button>
            ) : null}
          </div>

          {busyAction === 'setup' && progress ? (
            <Banner kind="info" icon="refresh">
              {progress.message}
            </Banner>
          ) : null}

          {deployError ? <Banner kind="fail">{deployError}</Banner> : null}

          {managedStatus?.running ? (
            <div className="pt-1 space-y-2.5">
              {!configMatches ? (
                <Banner kind="warn" icon="alert">
                  O365 配置已修改，请先点击上方「重新配置并重启」应用后再完成授权。
                </Banner>
              ) : authReady && !reauthOpen ? (
                <Banner kind="info" icon="check">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-[13px]">
                    <span>已完成 Microsoft 365 授权，可点击下方「开始同步」继续。</span>
                    <button
                      type="button"
                      className="help-link"
                      onClick={() => setReauthOpen(true)}
                    >
                      重新授权 / 切换账号
                    </button>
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
            <div className="text-[13px] text-ink-fg-2">
              点击上方「一键部署并启动 DavMail」后，将在此处引导完成首次 Microsoft 365 OAuth 授权。
            </div>
          )}
        </div>
      ) : (
        <>
          {/* davmail 外部桥探测状态 */}
          {davDetect === null ? (
            <div className="fld flex items-center gap-2 text-ink-fg-2">
              <Icon name="refresh" size={14} cls="spin" /> 正在检测外部 davmail 桥…
            </div>
          ) : davDetect.imapReachable && davDetect.smtpReachable ? (
            <Banner kind="info" icon="check">
              已检测到外部 davmail 桥 (IMAP {host}:{imapPort} · SMTP :{smtpPort})。
            </Banner>
          ) : (
            <Banner kind="warn" icon="alert">
              <div className="font-semibold text-[13px] mb-0.5">
                {davDetect.imapReachable || davDetect.smtpReachable
                  ? '外部 davmail 桥端口未全部就绪'
                  : '未检测到外部 davmail 桥'}
              </div>
              <div className="text-[13px] text-ink-fg-1">
                IMAP {host}:{imapPort} {davDetect.imapReachable ? '✓ 可达' : '✗ 不通'} · SMTP :
                {smtpPort} {davDetect.smtpReachable ? '✓ 可达' : '✗ 不通'}。如需免手动配置，可切换上方「内置一键部署」。
              </div>
            </Banner>
          )}

          <Field label="认证方式" icon="key">
            <div className="flex items-center justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="text-[14px] text-ink-fg">使用 PoC 默认密钥</div>
                <div className="text-[13px] text-ink-fg-2 mt-0.5">
                  开启则用内置共享密钥 (DAVMAIL_POC_MODE=true)；关闭需手填 cipher key。
                </div>
              </div>
              <Toggle
                aria-label="使用 PoC 默认密钥"
                on={pocMode}
                onChange={(v) => set('DAVMAIL_POC_MODE', v)}
              />
            </div>
          </Field>

          {!pocMode && (
            <Field
              label="Cipher Key (DAVMAIL_POC_CIPHER_KEY)"
              icon="lock"
              required
              error={showErr('DAVMAIL_POC_CIPHER_KEY')}
              hint="DavMail OAuth cipher 密钥 (写入 .env，镜像到钥匙串)"
            >
              <input
                className={`fld mono ${showErr('DAVMAIL_POC_CIPHER_KEY') ? 'err' : ''}`}
                placeholder="cipher key…"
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
            <button
              type="button"
              className="flex items-center gap-1.5 text-[13px] text-ink-fg-2 hover:text-ink-fg transition"
              onClick={() => setAdvOpen(!advOpen)}
            >
              <Icon name={advOpen ? 'x' : 'settings'} size={13} />{' '}
              {advOpen ? '收起高级连接设置' : '高级连接设置 (host / port)'}
            </button>
            {advOpen && (
              <div className="flex flex-col gap-3 mt-3 step-enter">
                <Field label="DavMail Host" icon="server">
                  <input
                    className="fld mono"
                    placeholder={DAVMAIL_DEFAULT_HOST}
                    value={form.DAVMAIL_HOST ?? ''}
                    onChange={(e) => set('DAVMAIL_HOST', e.target.value)}
                  />
                </Field>
                <div className="grid grid-cols-2 gap-3">
                  <Field label="IMAP Port" icon="server">
                    <input
                      className="fld mono"
                      placeholder={DAVMAIL_DEFAULT_IMAP_PORT}
                      value={form.DAVMAIL_IMAP_PORT ?? ''}
                      onChange={(e) => set('DAVMAIL_IMAP_PORT', e.target.value)}
                    />
                  </Field>
                  <Field label="SMTP Port" icon="server">
                    <input
                      className="fld mono"
                      placeholder={DAVMAIL_DEFAULT_SMTP_PORT}
                      value={form.DAVMAIL_SMTP_PORT ?? ''}
                      onChange={(e) => set('DAVMAIL_SMTP_PORT', e.target.value)}
                    />
                  </Field>
                </div>
                <Field label="CalDAV Port" icon="calendar">
                  <input
                    className="fld mono"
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
  exchanging: '正在换取访问令牌…',
  discovering: '正在识别邮件库与日历库…',
  need_selection: '请在下面各选一个数据库。',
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
      return '本机 9280 / 9281 端口都被占用，收不到 Notion 的回调。关掉占用这两个端口的程序后重试。'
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
      return '授权失败，原有配置未改动 —— 可以重试，或在下面手动填写。'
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
}

export function NotionAuthBlock({
  connected,
  onConnected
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
  const canSubmit = emailId !== '' && calendarId !== '' && emailId !== calendarId && !flow.busy

  if (connected) {
    return (
      <Banner kind="accent" icon="check">
        <div className="font-semibold text-[13px] mb-0.5">
          已连接 Notion{connected.workspaceName ? ` · ${connected.workspaceName}` : ''}
        </div>
        <div className="text-[12.5px] text-ink-fg-1">
          邮件库「{connected.emailDbTitle || '未命名'}」、日历库「
          {connected.calendarDbTitle || '未命名'}」已自动写入配置，无需手填。
        </div>
      </Banner>
    )
  }

  return (
    <Field
      label="连接 Notion（推荐）"
      icon="plug"
      hint="点一下在浏览器完成授权，可顺带复制官方模板；Token 与两个数据库 ID 会自动写入，不用手填。也可以跳过，用下面的字段手动填写。"
    >
      <div className="flex flex-col gap-2.5">
        <div>
          <button type="button" className="btn-sec" onClick={flow.start} disabled={busy}>
            <Icon name={busy ? 'refresh' : 'external'} size={14} cls={busy ? 'spin' : undefined} />
            {busy ? '授权进行中…' : '连接 Notion'}
          </button>
          {busy && (
            <button
              type="button"
              className="btn-sec ml-2"
              onClick={() => {
                setEmailId('')
                setCalendarId('')
                flow.cancel()
              }}
            >
              取消
            </button>
          )}
        </div>

        {flow.phase !== null && flow.phase !== 'done' && (
          <Banner kind={flow.phase === 'error' ? 'fail' : 'info'}>
            <div className="text-[12.5px] text-ink-fg-1">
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
                className="fld"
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
            <div className="selwrap">
              <select
                className="fld"
                aria-label="日历库"
                value={calendarId}
                onChange={(e) => setCalendarId(e.target.value)}
              >
                <option value="" disabled>
                  选择日历库
                </option>
                {candidates.map((c) => (
                  <option key={c.id} value={c.id} disabled={!(c.role === 'calendar' && c.valid)}>
                    {notionCandidateLabel(c, 'calendar')}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <button
                type="button"
                className="btn-primary"
                disabled={!canSubmit}
                onClick={() => flow.submitSelection(emailId, calendarId)}
              >
                使用所选数据库
              </button>
            </div>
          </div>
        )}
      </div>
    </Field>
  )
}
