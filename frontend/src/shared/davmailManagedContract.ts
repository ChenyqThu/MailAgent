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

export type DavmailAuthPreset = 'official_oidc' | 'outlook_sim'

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

export type DavmailManagedSetupResult =
  | { ok: true; status: DavmailManagedStatus; restartRequired?: boolean }
  | { ok: false; error: { code: string; message: string } }

export type DavmailManagedActionResult =
  | { ok: true; status: DavmailManagedStatus }
  | { ok: false; error: { code: string; message: string } }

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

export type DavmailManagedAuthCompleteResult = DavMailReauthResult
