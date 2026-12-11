// IPC handlers for built-in managed DavMail 7.1.0 (status / setup / start / stop / restart / OAuth auth).

import { app, BrowserWindow } from 'electron'

import type { DavMailReauthStart } from '@shared/api/types/davmail'
import {
  DAVMAIL_MANAGED_IPC,
  computeOAuthConfigFingerprint,
  normalizeAccountEmail,
  type DavmailManagedActionResult,
  type DavmailManagedAuthCompleteInput,
  type DavmailManagedAuthCompleteResult,
  type DavmailManagedAuthStartInput,
  type DavmailManagedAuthStartResult,
  type DavmailManagedConfigSummary,
  type DavmailManagedProgressEvent,
  type DavmailManagedSetupInput,
  type DavmailManagedSetupResult,
  type DavmailManagedStatus
} from '@shared/davmailManagedContract'

import { getBackendLifecycle } from '../backend_lifecycle'
import { callCli } from '../cli_runner'
import { getDavMailManager } from '../davmail_manager'
import { typedIpcHandle } from '../ipc/typedHandle'
import { getCliApiKey } from '../keychain'

/** 失败的技术原因：错误码加原始报错。 */
function failureDetail(err: unknown): string {
  const { errorCode, message } = err as Error & { errorCode?: string }
  return errorCode ? `${errorCode}: ${message}` : (message ?? String(err))
}

interface ManagedAuthSession {
  userEmail: string
  configFingerprint: string
  expiresAt: number
}

const MANAGED_SESSION_TTL_MS = 15 * 60_000
const _managedSessions = new Map<string, ManagedAuthSession>()
let _authCompleteInFlight = false

export function _resetDavmailManagedHandlerStateForTests(): void {
  _managedSessions.clear()
  _authCompleteInFlight = false
}

function broadcastProgress(ev: DavmailManagedProgressEvent): void {
  try {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue
      win.webContents.send(DAVMAIL_MANAGED_IPC.progress, ev)
    }
  } catch {
    /* ignore window teardown races */
  }
}

async function waitForApiHealth(port: number, timeoutMs = 12_000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const resp = await fetch(`http://127.0.0.1:${port}/api/health`)
      if (resp.ok) return true
    } catch {
      /* api not listening yet */
    }
    await new Promise((resolve) => setTimeout(resolve, 300))
  }
  return false
}

function buildManagedCliEnv(
  userEmail: string,
  summary: DavmailManagedConfigSummary,
  cipherKey: string,
  davmailRoot: string
): Record<string, string> {
  return {
    MAILAGENT_BACKEND: 'davmail',
    DAVMAIL_MANAGED: 'true',
    DAVMAIL_ROOT: davmailRoot,
    USER_EMAIL: userEmail,
    DAVMAIL_HOST: '127.0.0.1',
    DAVMAIL_IMAP_PORT: String(summary.imapPort),
    DAVMAIL_SMTP_PORT: String(summary.smtpPort),
    DAVMAIL_CALDAV_PORT: String(summary.caldavPort),
    DAVMAIL_POC_MODE: 'false',
    DAVMAIL_POC_CIPHER_KEY: cipherKey
  }
}

export function registerDavmailManagedHandlers(): void {
  const mgr = getDavMailManager()

  typedIpcHandle(DAVMAIL_MANAGED_IPC.status, async (): Promise<DavmailManagedStatus> => {
    return mgr.getStatus()
  })

  typedIpcHandle(
    DAVMAIL_MANAGED_IPC.setup,
    async (_evt, input: DavmailManagedSetupInput): Promise<DavmailManagedSetupResult> => {
      return mgr.setup(input, broadcastProgress)
    }
  )

  typedIpcHandle(DAVMAIL_MANAGED_IPC.start, async (): Promise<DavmailManagedActionResult> => {
    const ok = await mgr.startAndWaitReady(20_000)
    const status = await mgr.getStatus()
    if (!ok) {
      return {
        ok: false,
        error: {
          code: 'E_START_FAILED',
          message: '没能启动 DavMail，请重试。',
          detail: `IMAP/SMTP 端口未就绪，日志：${mgr.logFilePath()}`
        }
      }
    }
    return { ok: true, status }
  })

  typedIpcHandle(DAVMAIL_MANAGED_IPC.stop, async (): Promise<DavmailManagedActionResult> => {
    await mgr.stop()
    return { ok: true, status: await mgr.getStatus() }
  })

  typedIpcHandle(DAVMAIL_MANAGED_IPC.restart, async (): Promise<DavmailManagedActionResult> => {
    const ok = await mgr.restart()
    const status = await mgr.getStatus()
    if (!ok) {
      return {
        ok: false,
        error: {
          code: 'E_RESTART_FAILED',
          message: '没能重启 DavMail，请重试。',
          detail: `IMAP/SMTP 端口未就绪，日志：${mgr.logFilePath()}`
        }
      }
    }
    return { ok: true, status }
  })

  typedIpcHandle(
    DAVMAIL_MANAGED_IPC.authStart,
    async (_evt, input?: DavmailManagedAuthStartInput): Promise<DavmailManagedAuthStartResult> => {
      const userEmail = (input?.userEmail ?? process.env.USER_EMAIL ?? '').trim()
      if (!userEmail) {
        return {
          ok: false,
          code: 'E_USER_EMAIL_MISSING',
          message: '请先填写邮箱地址'
        }
      }
      try {
        const now = Date.now()
        for (const [k, sess] of _managedSessions) {
          if (sess.expiresAt <= now) _managedSessions.delete(k)
        }
        const summary = mgr.readConfigSummary()
        const configFingerprint = summary.configFingerprint ?? computeOAuthConfigFingerprint(summary)
        const cipherKey = mgr.ensureCipherKey()
        const data = (await callCli(['davmail', 'auth-start'], {
          timeoutMs: 20_000,
          env: buildManagedCliEnv(userEmail, summary, cipherKey, mgr.resolveRoot())
        })) as DavMailReauthStart
        const expiresAt =
          typeof data.expires_at === 'number' && Number.isFinite(data.expires_at)
            ? Math.min(now + MANAGED_SESSION_TTL_MS, data.expires_at * 1000)
            : now + MANAGED_SESSION_TTL_MS
        _managedSessions.set(data.session_id, {
          userEmail: normalizeAccountEmail(userEmail),
          configFingerprint,
          expiresAt
        })
        return { ok: true, data }
      } catch (err) {
        return {
          ok: false,
          code: 'E_AUTH_START',
          message: '出了点问题，请重试。',
          detail: failureDetail(err)
        }
      }
    }
  )

  typedIpcHandle(
    DAVMAIL_MANAGED_IPC.authComplete,
    async (
      _evt,
      input: DavmailManagedAuthCompleteInput
    ): Promise<DavmailManagedAuthCompleteResult> => {
      if (_authCompleteInFlight) {
        return {
          ok: false,
          stage: 'verify',
          code: 'E_BUSY',
          message: '正在完成认证，请勿重复提交'
        }
      }
      _authCompleteInFlight = true
      try {
        const userEmail = (input?.userEmail ?? process.env.USER_EMAIL ?? '').trim()
        if (!userEmail) {
          return {
            ok: false,
            stage: 'parse',
            code: 'E_USER_EMAIL_MISSING',
            message: '请先填写邮箱地址'
          }
        }
        const sessionId = (input?.sessionId ?? '').trim()
        const session = sessionId ? _managedSessions.get(sessionId) : undefined
        const now = Date.now()
        if (!session || session.expiresAt <= now) {
          if (sessionId) _managedSessions.delete(sessionId)
          return {
            ok: false,
            stage: 'session',
            code: 'E_SESSION_EXPIRED',
            message: '授权会话无效或已过期，请重新点击登录并获取授权页。'
          }
        }
        const normEmail = normalizeAccountEmail(userEmail)
        if (session.userEmail !== normEmail) {
          return {
            ok: false,
            stage: 'session',
            code: 'E_ACCOUNT_MISMATCH',
            message: '邮箱地址与当前授权会话不一致，请重新获取登录链接。'
          }
        }
        const summary = mgr.readConfigSummary()
        const currentFp = summary.configFingerprint ?? computeOAuthConfigFingerprint(summary)
        if (session.configFingerprint !== currentFp) {
          return {
            ok: false,
            stage: 'session',
            code: 'E_CONFIG_CHANGED',
            message: 'DavMail 的登录设置已经改过，请重新获取链接。'
          }
        }

        if (!mgr.isRunning()) {
          const started = await mgr.startAndWaitReady(20_000)
          if (!started) {
            return {
              ok: false,
              stage: 'verify',
              code: 'E_START_FAILED',
              message: 'DavMail 没能启动，暂时无法完成认证。请先启动 DavMail，再重试。',
              detail: `IMAP/SMTP 端口未就绪，日志：${mgr.logFilePath()}`
            }
          }
        }

        const cipherKey = mgr.ensureCipherKey()
        const hasApiKey = Boolean(
          process.env.MAILAGENT_CLI_API_KEY?.trim() || (await getCliApiKey().catch(() => null))?.trim()
        )
        const cliEnv: Record<string, string> = {
          ...buildManagedCliEnv(userEmail, summary, cipherKey, mgr.resolveRoot()),
          ...(!hasApiKey ? { MAILAGENT_MANAGED_ONBOARDING_AUTH: '1' } : {})
        }

        const result = (await callCli(['davmail', 'auth-complete'], {
          write: true,
          needsAuth: true,
          timeoutMs: 90_000,
          input: input.callback,
          env: cliEnv
        })) as DavmailManagedAuthCompleteResult

        if (result.ok || result.stage !== 'parse') {
          _managedSessions.delete(sessionId)
        }
        if (!result.ok) {
          return result
        }

        const hadPendingActivation = mgr.hasPendingActivationFor(userEmail, currentFp)
        const lifecycle = getBackendLifecycle()
        if (hadPendingActivation) {
          await Promise.all([
            lifecycle.stopServiceByName('serve'),
            lifecycle.stopServiceByName('serve-api')
          ])
        }

        const commitRes = mgr.recordAuthVerifiedAndCommit(userEmail, currentFp)
        if (!commitRes.ok) {
          if (hadPendingActivation) {
            await Promise.all([
              lifecycle.restartService('serve').catch(() => undefined),
              lifecycle.restartService('serve-api').catch(() => undefined)
            ])
          }
          return {
            ok: false,
            stage: 'write',
            ...commitRes.error
          }
        }

        let effectiveRestartRequired = commitRes.restartRequired
        let servicesRestarted = false
        if (hadPendingActivation || commitRes.restartRequired) {
          try {
            await Promise.all([
              lifecycle.restartService('serve'),
              lifecycle.restartService('serve-api')
            ])
            if (app?.isPackaged) {
              const rawPort = Number.parseInt(process.env.MAILAGENT_API_PORT ?? '8200', 10)
              const apiPort = Number.isFinite(rawPort) && rawPort > 0 ? rawPort : 8200
              const healthy = await waitForApiHealth(apiPort)
              if (healthy) {
                effectiveRestartRequired = false
                servicesRestarted = true
              }
            }
          } catch {
            effectiveRestartRequired = true
          }
        }

        return {
          ...result,
          restartRequired: effectiveRestartRequired,
          servicesRestarted,
          status: await mgr.getStatus()
        }
      } catch (err) {
        return {
          ok: false,
          stage: 'verify',
          code: 'E_AUTH_COMPLETE',
          message: '没能完成认证，请再试一次。仍然不行时，请重新获取链接。',
          detail: failureDetail(err)
        }
      } finally {
        _authCompleteInFlight = false
      }
    }
  )
}
