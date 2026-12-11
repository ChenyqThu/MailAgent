// 内置托管 DavMail IPC 契约（零运行时依赖叶子模块，main / renderer / shared 共用）。

import type { DavMailReauthResult, DavMailReauthStart } from '@shared/api/types/davmail'

export const DAVMAIL_MANAGED_IPC = {
  status: 'davmailManaged:status',
  setup: 'davmailManaged:setup',
  start: 'davmailManaged:start',
  stop: 'davmailManaged:stop',
  restart: 'davmailManaged:restart',
  authStart: 'davmailManaged:authStart',
  authComplete: 'davmailManaged:authComplete',
  progress: 'davmailManaged:progress'
} as const

export const DAVMAIL_OFFICIAL_CLIENT_ID = 'facd6cff-a294-4415-b59f-c5b01937d7bd'
export const DAVMAIL_OUTLOOK_CLIENT_ID = 'd3590ed6-52b3-4102-aeff-aad2292ab01c'
export const DAVMAIL_NATIVE_REDIRECT_URI =
  'https://login.microsoftonline.com/common/oauth2/nativeclient'
export const DAVMAIL_OOB_REDIRECT_URI = 'urn:ietf:wg:oauth:2.0:oob'

export type DavmailAuthPreset = 'official_oidc' | 'outlook_sim'

export function normalizeAccountEmail(email?: string | null): string {
  return (email ?? '').trim().toLowerCase()
}

/** 计算 O365 Graph OAuth 配置的规范指纹（renderer / main 共享，不依赖 Node 模块）。 */
export function computeOAuthConfigFingerprint(cfg: {
  authPreset?: DavmailAuthPreset
  clientId?: string
  tenantId?: string
  redirectUri?: string
  scope?: string
}): string {
  const preset: DavmailAuthPreset =
    cfg.authPreset === 'outlook_sim' ? 'outlook_sim' : 'official_oidc'
  if (preset === 'outlook_sim') {
    return JSON.stringify(['outlook_sim', DAVMAIL_OUTLOOK_CLIENT_ID, '', DAVMAIL_OOB_REDIRECT_URI, ''])
  }
  const clientId = (cfg.clientId ?? '').trim() || DAVMAIL_OFFICIAL_CLIENT_ID
  const tenantId = (cfg.tenantId ?? '').trim() || 'common'
  const redirectUri = (cfg.redirectUri ?? '').trim() || DAVMAIL_NATIVE_REDIRECT_URI
  const scope = (cfg.scope ?? '').trim()
  return JSON.stringify(['official_oidc', clientId, tenantId, redirectUri, scope])
}

export interface DavmailJavaInfo {
  found: boolean
  path?: string
  version?: string
  major?: number
  source?: 'managed' | 'system'
}

export interface DavmailManagedConfigSummary {
  authPreset?: DavmailAuthPreset
  clientId?: string
  tenantId?: string
  redirectUri?: string
  scope?: string
  imapPort: number
  smtpPort: number
  caldavPort: number
  hasToken: boolean
  configFingerprint?: string
}

export interface DavmailManagedStatus {
  managed: boolean
  running: boolean
  installed: boolean
  version: string
  rootDir: string
  java: DavmailJavaInfo
  config: DavmailManagedConfigSummary
  ports: {
    host: string
    imapPort: number
    smtpPort: number
    caldavPort: number
    imapReachable: boolean
    smtpReachable: boolean
  }
  externalBridgeUp: boolean
  verifiedAccount?: string | null
  verifiedConfigFingerprint?: string | null
  pendingActivation?: boolean
}

export interface DavmailManagedSetupInput {
  userEmail?: string
  authPreset: DavmailAuthPreset
  clientId?: string
  tenantId?: string
  redirectUri?: string
  scope?: string
  imapPort?: number
  smtpPort?: number
  caldavPort?: number
  downloadJreIfMissing?: boolean
  commitToEnv?: boolean
}

/** `message` 直接给用户看；技术原因放 `detail`，界面用「复制详情」带出。 */
export interface DavmailManagedError {
  code: string
  message: string
  detail?: string
}

export type DavmailManagedSetupResult =
  | {
      ok: true
      status: DavmailManagedStatus
      restartRequired?: boolean
      pendingAuth?: boolean
    }
  | { ok: false; error: DavmailManagedError }

export type DavmailManagedActionResult =
  | { ok: true; status: DavmailManagedStatus }
  | { ok: false; error: DavmailManagedError }

export interface DavmailManagedProgressEvent {
  stage:
    | 'checking_java'
    | 'downloading_jre'
    | 'downloading_davmail'
    | 'writing_config'
    | 'starting'
    | 'ready'
    | 'error'
  message: string
  percent?: number
}

export interface DavmailManagedAuthStartInput {
  userEmail?: string
}

export type DavmailManagedAuthStartResult =
  | { ok: true; data: DavMailReauthStart }
  | { ok: false; code: string; message: string }

export interface DavmailManagedAuthCompleteInput {
  sessionId: string
  callback: string
  userEmail?: string
}

export type DavmailManagedAuthCompleteResult = DavMailReauthResult & {
  restartRequired?: boolean
  /** 认证时顺带重启了两个后台服务，并确认已恢复运行。 */
  servicesRestarted?: boolean
  status?: DavmailManagedStatus
}
