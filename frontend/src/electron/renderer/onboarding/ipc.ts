// Onboarding IPC client — typed wrappers over window.electron.ipcRenderer.invoke
// for every onboarding:* channel (contract owned by Lane 2 / handlers/onboarding.ts).
//
// Defensive by design: getInvoke() returns a REJECTING stub when the preload
// bridge is missing (never throws synchronously) so callers' .catch() paths see
// it. Each wrapper preserves the channel's documented shape; callers add their
// own try/catch + graceful-degradation fallbacks (the wizard must never
// white-screen when a single channel errors or the preload is absent).

import { loopbackBaseUrl } from '@shared/api/ElectronApi'
import { HttpApi } from '@shared/api/HttpApi'
import type { FolderDiscoverResult, FolderSetWhitelistResult } from '@shared/api/types'
import type { MailBackendKind } from '@shared/lib/mailBackend'
import type { LlmProviderTestResult } from '@shared/onboarding/llmProviderTemplates'

export type Status = 'pass' | 'fail' | 'warn'

type IpcInvoke = (channel: string, ...args: unknown[]) => Promise<unknown>

/** Resolve the preload-exposed invoke fn, or — when the preload bridge is
 *  missing — return a stub that *rejects* (never throws synchronously).
 *
 *  Why a rejecting stub instead of throwing: every wrapper is called as
 *  `getInvoke()(channel)` *inside* a `void ipc.X().then().catch()` chain, often
 *  from a useEffect. A synchronous throw here fires BEFORE the returned Promise
 *  exists, so the chained `.catch()` can't see it — the exception bubbles as a
 *  React render-phase error and (with no ErrorBoundary) white-screens the whole
 *  onboarding window. Returning a rejecting invoke routes the missing-preload
 *  case through the SAME `.catch()` graceful-degradation paths the wizard
 *  already has (StepFDA degradeToWarn / StepConfig setAccounts([]) / syncProgress
 *  silent), so a broken preload degrades instead of dead-ending. */
function getInvoke(): IpcInvoke {
  const w = window as unknown as { electron?: { ipcRenderer?: { invoke?: IpcInvoke } } }
  const fn = w.electron?.ipcRenderer?.invoke
  if (typeof fn !== 'function') {
    return () =>
      Promise.reject(
        new Error(
          'onboarding IPC: window.electron.ipcRenderer.invoke missing — preload not loaded?'
        )
      )
  }
  return fn
}

// ─── Channel response shapes (match CONTRACT in handlers/onboarding.ts) ──────

export type UserState = 'new' | 'config-incomplete' | 'configured'

export interface StatusResult {
  state: UserState
  /** 已有配置里还缺的必填项（环境变量名）；不是 'config-incomplete' 时为空。 */
  missing: string[]
}

export interface CheckEnvResult {
  os: Status
  pythonRuntime: Status
  dataWritable: Status
  /** 只在 macOS 上用 Mail.app 收信时出现。 */
  fda?: Status
  automation?: Status
  /** 只在 Windows 上用 Outlook 收信时出现：本机是否装有经典版 Outlook。 */
  outlook?: Status
}

export type PrivacyPane = 'AllFiles' | 'Automation'

export interface OpenPrivacyPaneResult {
  ok: boolean
}

export interface ListMailAccountsResult {
  accounts: string[]
  mailboxes: string[]
  error?: string
}

/** onboarding:detectDavmail — TCP 探 davmail 桥 (IMAP/SMTP) + best-effort 从老 .env
 *  读预填值。cipher 绝不明文回传, 只回 detected.hasCipher boolean。 */
export interface DetectDavmailResult {
  bridgeUp: boolean
  imapReachable: boolean
  smtpReachable: boolean
  host: string
  imapPort: number
  smtpPort: number
  detected: {
    host?: string
    imapPort?: number
    smtpPort?: number
    caldavPort?: number
    pocMode?: boolean
    hasCipher?: boolean
    userEmail?: string
  }
}

export interface SyncProgressResult {
  exists: boolean
  total: number
  byStatus: Record<string, number>
  synced: number
  dbVersion: number | null
  ready: boolean
}

export interface IpcError {
  code: string
  message: string
}

/** Backend selection — 单源在 @shared/lib/mailBackend（mirrors config.py
 *  MAILAGENT_BACKEND value domain）；这里 re-export 保住既有 import 路径。 */
export type BackendKind = MailBackendKind

/** Plugin keys the wizard collects (core 'notion' is always on, not sent). */
export interface PluginFlags {
  llm?: boolean
  calendar?: boolean
  [key: string]: boolean | undefined
}

export interface CompleteConfig {
  NOTION_TOKEN: string
  EMAIL_DATABASE_ID: string
  USER_EMAIL: string
  CALENDAR_DATABASE_ID?: string
  MAIL_ACCOUNT_NAME?: string
  MAILAGENT_BACKEND: BackendKind
  /** comma-joined mailbox list, e.g. "收件箱,已发送" */
  SYNC_MAILBOXES?: string
  plugins?: PluginFlags
  // — DavMail 连接配置 (仅 davmail 后端时携带; handler 在 applescript 模式忽略)。
  DAVMAIL_MANAGED?: 'true' | 'false'
  DAVMAIL_HOST?: string
  DAVMAIL_IMAP_PORT?: string
  DAVMAIL_SMTP_PORT?: string
  DAVMAIL_CALDAV_PORT?: string
  DAVMAIL_POC_MODE?: 'true' | 'false'
  DAVMAIL_POC_CIPHER_KEY?: string
}

export interface CompleteResult {
  ok: boolean
  ready?: boolean
  /** 仅 commitConfig：写完后的配置里 Notion 密钥和邮件数据库 ID 都有值（授权写入、手填或原来就有）。 */
  notionEnabled?: boolean
  error?: IpcError
}

/** commitConfig: 写核心 .env (无 plugin flag) + 起后端, 不 reload。 */
export type CommitConfigResult = CompleteResult

/** finalize 入参: 仅插件勾选 (核心配置已由 commitConfig 写过)。 */
export interface FinalizeArg {
  plugins?: PluginFlags
}

export interface FinalizeResult {
  ok: boolean
  error?: IpcError
}

export interface DetectLegacyResult {
  found: boolean
  oldDataPath?: string
  dbVersion?: number | null
  emailCount?: number
  sizeBytes?: number
  hasConfig?: boolean
}

export interface LegacyInheritResult {
  ok: boolean
  backupPath?: string
  error?: IpcError
}

export interface LegacyMigrateResult {
  ok: boolean
  dbVersionBefore?: number | null
  dbVersionAfter?: number | null
  ready?: boolean
  error?: IpcError
}

export interface VerifyCheck {
  key: string
  label: string
  pass: boolean
}

export interface LegacyVerifyResult {
  verified: boolean
  checks: VerifyCheck[]
  emailCount?: number
}

export interface LegacyRollbackResult {
  ok: boolean
  error?: IpcError
}

export interface BootBackendResult {
  ok: boolean
  ready?: boolean
  error?: IpcError
}

// ─── Typed wrappers ──────────────────────────────────────────────────────────

export function status(): Promise<StatusResult> {
  return getInvoke()('onboarding:status') as Promise<StatusResult>
}

export function checkEnv(backend: BackendKind): Promise<CheckEnvResult> {
  return getInvoke()('onboarding:checkEnv', { backend }) as Promise<CheckEnvResult>
}

export function openPrivacyPane(pane: PrivacyPane): Promise<OpenPrivacyPaneResult> {
  return getInvoke()('onboarding:openPrivacyPane', { pane }) as Promise<OpenPrivacyPaneResult>
}

export function listMailAccounts(): Promise<ListMailAccountsResult> {
  return getInvoke()('onboarding:listMailAccounts') as Promise<ListMailAccountsResult>
}

/** 探 davmail 桥 (IMAP/SMTP TCP 可达) + 从老 .env best-effort 预填。davmail 分支
 *  StepConfig 进入时调一次。arg 省略 → 默认 127.0.0.1/1143/1025。 */
export function detectDavmail(arg?: {
  host?: string
  imapPort?: number
  smtpPort?: number
}): Promise<DetectDavmailResult> {
  return getInvoke()('onboarding:detectDavmail', arg) as Promise<DetectDavmailResult>
}

export function syncProgress(): Promise<SyncProgressResult> {
  return getInvoke()('onboarding:syncProgress') as Promise<SyncProgressResult>
}

export function complete(cfg: CompleteConfig): Promise<CompleteResult> {
  return getInvoke()('onboarding:complete', cfg) as Promise<CompleteResult>
}

/** 写核心 .env + 起后端 (不 reload)。NEW flow 在 StepConfig "开始同步" 时调,
 *  让后端先起, StepSync 才能轮询真实进度。handler 经 buildCoreConfigPatch 剔除
 *  plugin flag, 所以传整个 cfg 也只落核心键。 */
export function commitConfig(cfg: CompleteConfig): Promise<CommitConfigResult> {
  return getInvoke()('onboarding:commitConfig', cfg) as Promise<CommitConfigResult>
}

/** 写 plugin flag + reload 进 app。NEW flow 在 StepDone "进入收件箱" 时调。 */
export function finalize(plugins?: PluginFlags): Promise<FinalizeResult> {
  return getInvoke()('onboarding:finalize', { plugins }) as Promise<FinalizeResult>
}

export function detectLegacy(): Promise<DetectLegacyResult> {
  return getInvoke()('onboarding:detectLegacy') as Promise<DetectLegacyResult>
}

export function legacyInherit(cfg?: CompleteConfig): Promise<LegacyInheritResult> {
  return getInvoke()('onboarding:legacyInherit', cfg) as Promise<LegacyInheritResult>
}

export function legacyMigrate(): Promise<LegacyMigrateResult> {
  return getInvoke()('onboarding:legacyMigrate') as Promise<LegacyMigrateResult>
}

export function legacyVerify(): Promise<LegacyVerifyResult> {
  return getInvoke()('onboarding:legacyVerify') as Promise<LegacyVerifyResult>
}

export function legacyRollback(): Promise<LegacyRollbackResult> {
  return getInvoke()('onboarding:legacyRollback') as Promise<LegacyRollbackResult>
}

/** 默认启动后重新加载进主界面；stay = 留在向导里，并如实返回有没有启动成功。 */
export function bootBackend(arg?: { stay?: boolean }): Promise<BootBackendResult> {
  return getInvoke()('onboarding:bootBackend', arg) as Promise<BootBackendResult>
}

/** 纯切界面: 主进程 reload 窗口去掉 ?onboarding=1, 不碰后端/数据。所有"进入主界面"
 *  的逃生口走它 (e.g. bootBackend hang 后"直接完成") —— 不像 bootBackend 会 waitReady
 *  可能 hang, enterApp 是同步 reload 必定生效。 */
export function enterApp(): Promise<{ ok: boolean }> {
  return getInvoke()('onboarding:enterApp') as Promise<{ ok: boolean }>
}

// ─── AI 模型 (可选) 步 (07-12 P3b) — provider registry 显隐 / 保存 / 连通性测试 ───

export interface LlmProviderStatusResult {
  enabled: boolean
}

/** HIGH-3 收紧后的形状: renderer 只挑模板 —— id/protocol/displayName/baseUrl 由 main
 *  从模板单源 (@shared/onboarding/llmProviderTemplates) 解析; baseUrl 仅 custom
 *  两模板生效 (main 校验 http/https + 拒 userinfo, 其余模板传值 = E_INVALID)。 */
export interface LlmProviderSaveArg {
  templateKey: string
  baseUrl?: string
  apiKey?: string
}

export interface LlmProviderSaveResult {
  ok: boolean
  error?: IpcError
}

/** Single-sourced in @shared/onboarding/llmProviderTemplates (issue #67 item 6) — main and
 *  renderer used to hand-copy this same IPC contract. Re-exported so `ipc.LlmProviderTestResult`
 *  keeps resolving for steps.tsx. NOTE: the same-named type in `@shared/hooks/useLlmProviders`
 *  is a DIFFERENT (stricter) contract — that one is the direct serve-api HTTP response. */
export type { LlmProviderTestResult }

/** provider registry flag 可观测 (后端未起 / flag off → {enabled:false} 隐藏该步)。 */
export function llmProviderStatus(): Promise<LlmProviderStatusResult> {
  return getInvoke()('onboarding:llmProviderStatus') as Promise<LlmProviderStatusResult>
}

/** 按模板创建 (或同 id upsert) provider 行。跳过该步 = 不调 = 零写入。 */
export function llmProviderSave(arg: LlmProviderSaveArg): Promise<LlmProviderSaveResult> {
  return getInvoke()('onboarding:llmProviderSave', arg) as Promise<LlmProviderSaveResult>
}

/** 连通性测试 (先存后测; serve-api 恒 200 + {ok,latencyMs,error})。main 只放行
 *  本次引导内 Save 过的 id (HIGH-3: 防对任意既有 provider 触发出网请求)。 */
export function llmProviderTest(id: string): Promise<LlmProviderTestResult> {
  return getInvoke()('onboarding:llmProviderTest', { id }) as Promise<LlmProviderTestResult>
}

// ─── 多文件夹同步 (P4) — onboarding 「选择文件夹」步骤 ──────────────────────────
//
// 经 loopback serve-api `/api/folder/*` 直连（与 ElectronApi.folder 共用 HttpApi）；
// http_client 在非 davmail 后端时会把 E_INVALID_ARG 收进 Error.code 抛出，StepFolders
// 据此走门控态（整步可跳过）。

function folderHttpApi(): HttpApi {
  return new HttpApi(loopbackBaseUrl(), { retryNetworkOnce: true })
}

/** 拉文件夹树 (davmail-only)。失败抛带 .code 的 Error (非 davmail = E_INVALID_ARG)。
 *  counts 默认 false, 对齐全链路新默认 (issue #45: 大邮箱逐文件夹 STATUS 分钟级,
 *  必超 StepFolders 8s hang 兜底); counts:true 仍可显式 opt-in。 */
export function discoverFolders(counts = false): Promise<FolderDiscoverResult> {
  return folderHttpApi().folder.discover({ counts })
}

/** 覆盖式保存白名单 (imap 原始名)。返回去重排序结果 + restart_required。 */
export function setFolderWhitelist(imapNames: string[]): Promise<FolderSetWhitelistResult> {
  return folderHttpApi().folder.setWhitelist(imapNames)
}
