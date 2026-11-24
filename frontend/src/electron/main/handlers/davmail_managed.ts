// IPC handlers for built-in managed DavMail 7.1.0 (status / setup / start / stop / restart / OAuth auth).

import { BrowserWindow } from 'electron'

import type { DavMailReauthStart } from '@shared/api/types/davmail'
import {
  DAVMAIL_MANAGED_IPC,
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

import { callCli } from '../cli_runner'
import { getDavMailManager } from '../davmail_manager'
import { typedIpcHandle } from '../ipc/typedHandle'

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

function buildManagedCliEnv(
  userEmail: string,
  summary: DavmailManagedConfigSummary,
  cipherKey: string
): Record<string, string> {
  return {
    MAILAGENT_BACKEND: 'davmail',
    DAVMAIL_MANAGED: 'true',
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
        error: { code: 'E_START_FAILED', message: '内置 DavMail 启动失败或端口未就绪' }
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
        error: { code: 'E_RESTART_FAILED', message: '内置 DavMail 重启失败或端口未就绪' }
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
          message: '请先填写邮箱地址 (USER_EMAIL)'
        }
      }
      try {
        const summary = mgr.readConfigSummary()
        const cipherKey = mgr.ensureCipherKey()
        const data = (await callCli(['davmail', 'auth-start'], {
          timeoutMs: 20_000,
          env: buildManagedCliEnv(userEmail, summary, cipherKey)
        })) as DavMailReauthStart
        return { ok: true, data }
      } catch (err) {
        const e = err as Error & { errorCode?: string; hint?: string }
        return {
          ok: false,
          code: e.errorCode ?? 'E_AUTH_START',
          message: e.hint ? `${e.message} (${e.hint})` : e.message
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
      const userEmail = (input?.userEmail ?? process.env.USER_EMAIL ?? '').trim()
      if (!userEmail) {
        return {
          ok: false,
          stage: 'parse',
          code: 'E_USER_EMAIL_MISSING',
          message: '请先填写邮箱地址 (USER_EMAIL)'
        }
      }
      if (!mgr.isRunning()) {
        const started = await mgr.startAndWaitReady(20_000)
        if (!started) {
          return {
            ok: false,
            stage: 'verify',
            code: 'E_START_FAILED',
            message: '内置 DavMail 未启动或端口未就绪，请先点击一键部署/启动后再授权。'
          }
        }
      }
      const summary = mgr.readConfigSummary()
      const cipherKey = mgr.ensureCipherKey()
      const cliEnv = buildManagedCliEnv(userEmail, summary, cipherKey)
      try {
        return (await callCli(['davmail', 'auth-complete'], {
          timeoutMs: 45_000,
          input: input.callback,
          env: cliEnv
        })) as DavmailManagedAuthCompleteResult
      } catch (err) {
        const e = err as Error & { errorCode?: string }
        return {
          ok: false,
          stage: 'verify',
          code: e.errorCode ?? 'E_AUTH_COMPLETE',
          message: e.message || '认证执行失败'
        }
      }
    }
  )
}
