// Sprint 18 §PR D / §PR E — pm2 restart-required banner state.
//
// 任何 env:set 返回 restartRequired=true → EnvField 调用 markRestartRequired
// 把 changedKeys merge 到 store; RestartBanner (PR E) 订阅 required 字段决定
// banner visible. 用户点 "立即重启" 触发 services:restart, restarting=true 期间
// 显示 spinner, 成功后 clearRestart() 隐 banner.
//
// changedKeys 用 Set 去重 — 用户连续改 3 个字段, banner 显示 "需要重启
// 才生效: MAIL_INBOX_NAME, RADAR_POLL_INTERVAL, FEISHU_NOTIFY_ENABLED" 而不
// 是 "MAIL_INBOX_NAME, MAIL_INBOX_NAME, RADAR_POLL_INTERVAL".

import type { TFunction } from 'i18next'
import { create } from 'zustand'

import type { MailApi } from '@shared/api/types'
import { errorMessage } from '@shared/lib/ipcErrors'
import { toastError, toastSuccess } from '@shared/state/toast'

const STATUS_PROBE_DELAY_MS = 1500
const STATUS_PROBE_TIMEOUT_MS = 5000

interface RestartStore {
  required: boolean
  changedKeys: string[]
  restarting: boolean
  lastRestartAt: number | null
  lastError: string | null

  markRestartRequired(keys: string[]): void
  clearRestart(): void
  setRestarting(b: boolean): void
  setRestartError(message: string | null): void
  setLastRestartAt(ts: number): void
}

export const useRestartStore = create<RestartStore>((set, get) => ({
  required: false,
  changedKeys: [],
  restarting: false,
  lastRestartAt: null,
  lastError: null,

  markRestartRequired(keys) {
    if (keys.length === 0) return
    const merged = new Set<string>(get().changedKeys)
    for (const k of keys) merged.add(k)
    set({ required: true, changedKeys: Array.from(merged) })
  },

  clearRestart() {
    set({ required: false, changedKeys: [], lastError: null })
  },

  setRestarting(b) {
    set({ restarting: b })
  },

  setRestartError(message) {
    set({ lastError: message })
  },

  setLastRestartAt(ts) {
    set({ lastRestartAt: ts })
  }
}))

/** 重启后台服务、确认恢复运行，并用提示报告结果（设置页横幅与 ⌘K 共用）。 */
export async function restartBackendServices(
  api: Pick<MailApi, 'services'>,
  t: TFunction
): Promise<void> {
  const { setRestarting, setRestartError, setLastRestartAt, clearRestart } =
    useRestartStore.getState()
  setRestarting(true)
  setRestartError(null)
  try {
    const result = await api.services.restart('mail-sync')
    if (result.ok) {
      // serve-api 同样读一份 pydantic .env 配置（例如 MEMORY_CAPTURE_MODEL 等），
      // 同步 best-effort 重启之；dev 模式下 serve-api 若未挂 pm2，失败不阻断。
      await api.services.restart('serve-api').catch(() => null)
      setLastRestartAt(Date.now())
      // Give pm2 a moment to bring the Python process back up before we
      // ask for status. Without the delay the jlist read often returns
      // 'stopping' for the entry that's mid-restart.
      await new Promise<void>((resolve) => {
        setTimeout(resolve, STATUS_PROBE_DELAY_MS)
      })
      const statusList = await Promise.race([
        api.services.status(),
        new Promise<null>((resolve) => {
          setTimeout(() => resolve(null), STATUS_PROBE_TIMEOUT_MS)
        })
      ])
      if (statusList === null) {
        // status probe didn't return — surface a softer warning and still
        // clear the restart-required flag (the restart itself succeeded
        // exit=0, the probe just couldn't confirm).
        toastSuccess(
          t('settings.restart.success', { defaultValue: '重启已触发' }),
          t('settings.restart.statusProbeSlow', {
            defaultValue: '服务状态确认超时, 请稍后在状态栏复核'
          })
        )
        clearRestart()
        return
      }
      const mailSync = statusList.find((s) => s.name === 'mail-sync')
      if (mailSync?.state === 'online') {
        toastSuccess(t('settings.restart.success', { defaultValue: '服务已重启' }))
        clearRestart()
      } else {
        const stateLabel = mailSync?.state ?? 'unknown'
        toastError(
          t('settings.restart.failed', { defaultValue: '重启验证失败' }),
          t('settings.restart.notOnline', {
            defaultValue: `mail-sync 当前状态: ${stateLabel}`,
            state: stateLabel
          })
        )
        setRestartError(`state=${stateLabel}`)
      }
    } else if (result.error?.code === 'E_PM2_NOT_FOUND') {
      toastError(
        t('settings.restart.pm2NotFound', { defaultValue: 'pm2 未找到' }),
        result.error.fallbackCommand ??
          t('settings.restart.pm2NotFoundHint', {
            defaultValue: '请在终端运行: pm2 restart mail-sync'
          })
      )
      setRestartError(result.error.message)
    } else {
      const message = result.error?.message ?? result.stderr ?? 'unknown'
      toastError(
        t('settings.restart.failed', { defaultValue: '重启失败' }),
        message.length > 200 ? message.slice(0, 200) + '…' : message
      )
      setRestartError(message)
    }
  } catch (err) {
    const message = errorMessage(err)
    toastError(t('settings.restart.failed', { defaultValue: '重启失败' }), message)
    setRestartError(message)
  } finally {
    setRestarting(false)
  }
}
