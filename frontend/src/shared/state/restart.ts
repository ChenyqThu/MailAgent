// Sprint 18 §PR D / §PR E — pm2 restart-required banner state.
//
// 任何 env:set 返回 restartRequired=true → EnvField 调用 markRestartRequired
// 把 changedKeys merge 到 store; RestartBanner (PR E) 订阅 required 字段决定
// banner visible. 用户点 "立即重启" 触发 services:restart, restarting=true 期间
// 显示 spinner, 成功后 clearRestart() 隐 banner.
//
// 「稍后提醒」只把横幅收成一行，changedKeys 留着，重启成功后才清。待生效的键连同这次启动的
// 编号存进 localStorage：macOS 上关掉主窗口时后台服务还在跑，重新开窗口要接着提醒；退出 App 时
// 后台服务一起停，下次启动就是新配置，编号对不上的丢掉。
//
// changedKeys 用 Set 去重 — 用户连续改 3 个字段, banner 显示 "需要重启
// 才生效: MAIL_INBOX_NAME, RADAR_POLL_INTERVAL, FEISHU_NOTIFY_ENABLED" 而不
// 是 "MAIL_INBOX_NAME, MAIL_INBOX_NAME, RADAR_POLL_INTERVAL".

import type { TFunction } from 'i18next'
import { create } from 'zustand'

import type { MailApi, ServiceRestartResult } from '@shared/api/types'
import { errorMessage } from '@shared/lib/ipcErrors'
import { toastError, toastSuccess } from '@shared/state/toast'

const STATUS_PROBE_DELAY_MS = 1500
const STATUS_PROBE_TIMEOUT_MS = 5000

const STORAGE_KEY = 'mailagent.pendingRestart'

export type BackendService = 'mail-sync' | 'serve-api'

/** 只有 serve-api 读的键：单独重启它之后，这些改动就生效了。 */
const SERVE_API_ONLY_KEYS: ReadonlySet<string> = new Set([
  'MAILAGENT_REMOTE_ACCESS_ENABLED',
  'CF_AUDIENCE',
  'CF_TEAM_DOMAIN',
  'MAILAGENT_API_ALLOWED_EMAIL'
])

interface RestartStore {
  required: boolean
  changedKeys: string[]
  /** 点过「稍后提醒」：横幅只显示一行。 */
  collapsed: boolean
  /** 要重新打开 App 才生效的改动，在各自那一行标注，不进横幅。 */
  reopenKeys: string[]
  restarting: boolean
  /** 重启过程中又改的键，这次重启不一定读得到，成功后仍算待生效。 */
  changedWhileRestarting: string[]
  lastRestartAt: number | null
  lastError: string | null

  markRestartRequired(keys: string[]): void
  setReopenPending(key: string, pending: boolean): void
  setCollapsed(collapsed: boolean): void
  clearRestart(): void
  setRestarting(b: boolean): void
  setRestartError(message: string | null): void
  setLastRestartAt(ts: number): void
}

interface PendingState {
  /** 主进程开窗口时经 `?launchId=` 带来。开发环境里换页会丢掉它，这时沿用存着的。 */
  launchId: string
  changedKeys: string[]
  reopenKeys: string[]
}

function readPending(): PendingState {
  const current = new URLSearchParams(globalThis.location?.search).get('launchId')
  const none = { launchId: current ?? '', changedKeys: [], reopenKeys: [] }
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}')
    const launchId = typeof saved?.launchId === 'string' ? saved.launchId : ''
    if (current !== null && current !== launchId) return none
    const keys = (value: unknown): string[] =>
      Array.isArray(value) ? value.filter((k) => typeof k === 'string') : []
    return { launchId, changedKeys: keys(saved?.changedKeys), reopenKeys: keys(saved?.reopenKeys) }
  } catch {
    return none
  }
}

const initial = readPending()

export const useRestartStore = create<RestartStore>((set, get) => ({
  required: initial.changedKeys.length > 0,
  changedKeys: initial.changedKeys,
  collapsed: false,
  reopenKeys: initial.reopenKeys,
  restarting: false,
  changedWhileRestarting: [],
  lastRestartAt: null,
  lastError: null,

  markRestartRequired(keys) {
    if (keys.length === 0) return
    const merge = (into: string[]): string[] => Array.from(new Set([...into, ...keys]))
    const { changedKeys, changedWhileRestarting, restarting } = get()
    set({
      required: true,
      changedKeys: merge(changedKeys),
      ...(restarting ? { changedWhileRestarting: merge(changedWhileRestarting) } : {})
    })
  },

  setReopenPending(key, pending) {
    const others = get().reopenKeys.filter((k) => k !== key)
    set({ reopenKeys: pending ? [...others, key] : others })
  },

  setCollapsed(collapsed) {
    set({ collapsed })
  },

  clearRestart() {
    const { restarting, changedWhileRestarting } = get()
    const changedKeys = restarting ? changedWhileRestarting : []
    set({
      required: changedKeys.length > 0,
      changedKeys,
      collapsed: false,
      lastError: null
    })
  },

  setRestarting(b) {
    set({ restarting: b, changedWhileRestarting: [] })
  },

  setRestartError(message) {
    set({ lastError: message })
  },

  setLastRestartAt(ts) {
    set({ lastRestartAt: ts })
  }
}))

useRestartStore.subscribe(({ changedKeys, reopenKeys }, prev) => {
  if (changedKeys === prev.changedKeys && reopenKeys === prev.reopenKeys) return
  try {
    const pending: PendingState = { launchId: initial.launchId, changedKeys, reopenKeys }
    localStorage.setItem(STORAGE_KEY, JSON.stringify(pending))
  } catch {
    /* 存不了就只留在内存里 */
  }
})

/** 全部重启成功。主进程会连带重建 AI 网关，等着重新打开 App 的开关也一起生效了。 */
function settleAll(): void {
  useRestartStore.getState().clearRestart()
  useRestartStore.setState({ reopenKeys: [] })
}

/** 单独重启 serve-api 成功：只清它自己读的键，其余改动还等着 mail-sync 重启。 */
function settleServeApiKeys(): void {
  const { changedKeys, changedWhileRestarting } = useRestartStore.getState()
  const left = changedKeys.filter(
    (k) => !SERVE_API_ONLY_KEYS.has(k) || changedWhileRestarting.includes(k)
  )
  useRestartStore.setState({ required: left.length > 0, changedKeys: left, lastError: null })
}

/** 开发环境没把 serve-api 交给 pm2 管时，pm2 会说找不到它：没有东西可重启，不算失败。 */
function isUnmanaged(result: ServiceRestartResult): boolean {
  return result.error?.code === 'E_PM2_FAILED' && /not found/i.test(result.stderr ?? '')
}

/**
 * 重启后台服务、确认恢复运行，并用提示报告结果。所有重启入口都走这里。
 * 默认 mail-sync 和 serve-api 都重启，成功后清空待生效的改动；只传 serve-api 时不动其余改动。
 * 返回是否成功；已经在重启时直接返回 false。
 */
export async function restartBackendServices(
  api: Pick<MailApi, 'services'>,
  t: TFunction,
  services: readonly BackendService[] = ['mail-sync', 'serve-api']
): Promise<boolean> {
  const { restarting, setRestarting, setRestartError, setLastRestartAt } =
    useRestartStore.getState()
  if (restarting) return false
  setRestarting(true)
  setRestartError(null)
  try {
    for (const service of services) {
      const result = await api.services.restart(service)
      if (result.ok || (service === 'serve-api' && services.length > 1 && isUnmanaged(result))) {
        continue
      }
      const message = result.error?.message ?? result.stderr ?? 'unknown'
      setRestartError(message)
      if (result.error?.code === 'E_PM2_NOT_FOUND') {
        toastError(
          t('settings.restart.pm2NotFound', { defaultValue: 'pm2 未找到' }),
          result.error.fallbackCommand ??
            t('settings.restart.pm2NotFoundHint', {
              defaultValue: '请在终端运行: pm2 restart mail-sync'
            })
        )
      } else {
        toastError(
          t(service === 'serve-api' ? 'settings.restart.apiFailed' : 'settings.restart.failed'),
          message.length > 200 ? message.slice(0, 200) + '…' : message
        )
      }
      return false
    }
    setLastRestartAt(Date.now())
    // Give pm2 a moment to bring the Python process back up before we
    // ask for status. Without the delay the jlist read often returns
    // 'stopping' for the entry that's mid-restart.
    await new Promise<void>((resolve) => {
      setTimeout(resolve, STATUS_PROBE_DELAY_MS)
    })
    if (!services.includes('mail-sync')) {
      // services.status() 不报告 serve-api，没法再确认一次。
      toastSuccess(t('settings.restart.success', { defaultValue: '服务已重启' }))
      settleServeApiKeys()
      return true
    }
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
      settleAll()
      return true
    }
    const mailSync = statusList.find((s) => s.name === 'mail-sync')
    if (mailSync?.state === 'online') {
      toastSuccess(t('settings.restart.success', { defaultValue: '服务已重启' }))
      settleAll()
      return true
    }
    const stateLabel = mailSync?.state ?? 'unknown'
    toastError(
      t('settings.restart.failed', { defaultValue: '重启验证失败' }),
      t('settings.restart.notOnline', {
        defaultValue: `mail-sync 当前状态: ${stateLabel}`,
        state: stateLabel
      })
    )
    setRestartError(`state=${stateLabel}`)
    return false
  } catch (err) {
    const message = errorMessage(err)
    toastError(t('settings.restart.failed', { defaultValue: '重启失败' }), message)
    setRestartError(message)
    return false
  } finally {
    setRestarting(false)
  }
}
