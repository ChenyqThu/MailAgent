// 全局快捷键：只呼出界面，不执行动作，不发网络请求。

import { app, globalShortcut, type BrowserWindow } from 'electron'

import { typedIpcHandle } from './ipc/typedHandle'
import { fetchAssistantSettings, isAssistantSettingsEvent } from './presence'
import { dispatchTrayAction, showTrayPopover } from './tray'

export const NEEDS_ME_ACCELERATOR = 'Control+Alt+Command+M'
export const QUICK_ADD_ACCELERATOR = 'Control+Alt+Command+A'
const SETTINGS_RETRY_INTERVAL_MS = 90_000

export type ShortcutRegistration = 'ok' | 'failed' | 'off'
export interface ShortcutStatus {
  enabled: boolean
  needsMe: ShortcutRegistration
  quickAdd: ShortcutRegistration
}

export interface RegisterGlobalShortcutsOptions {
  ensureMainWindow: () => Promise<BrowserWindow | null>
  resolveApiPort: () => number
  onSseEvent?: (listener: (payload: unknown) => void) => () => void
  onStatusChange?: (status: ShortcutStatus) => void
}

let _status: ShortcutStatus = { enabled: false, needsMe: 'off', quickAdd: 'off' }
let _ipcRegistered = false

function tryRegister(accelerator: string, callback: () => void): ShortcutRegistration {
  try {
    return globalShortcut.register(accelerator, callback) ? 'ok' : 'failed'
  } catch {
    return 'failed'
  }
}

/** 呼出「需要我」/ 快速添加；托盘关掉时改开主窗口的「今天」。 */
export function revealQuickAccess(
  focus: 'deck' | 'quick-add',
  ensureMainWindow: () => Promise<BrowserWindow | null>
): void {
  if (!showTrayPopover(focus)) {
    void dispatchTrayAction({ kind: 'openToday' }, ensureMainWindow)
  }
}

export function registerGlobalShortcuts(opts: RegisterGlobalShortcutsOptions): () => void {
  const reveal = (focus: 'deck' | 'quick-add'): void =>
    revealQuickAccess(focus, opts.ensureMainWindow)

  const unregister = (): void => {
    globalShortcut.unregister(NEEDS_ME_ACCELERATOR)
    globalShortcut.unregister(QUICK_ADD_ACCELERATOR)
    _status = { enabled: false, needsMe: 'off', quickAdd: 'off' }
  }

  let applied = false
  const apply = (enabled: boolean): void => {
    applied = true
    if (enabled === _status.enabled) return
    if (!enabled) {
      unregister()
    } else {
      _status = {
        enabled: true,
        needsMe: tryRegister(NEEDS_ME_ACCELERATOR, () => reveal('deck')),
        quickAdd: tryRegister(QUICK_ADD_ACCELERATOR, () => reveal('quick-add'))
      }
    }
    opts.onStatusChange?.({ ..._status })
  }

  const refresh = async (): Promise<void> => {
    const settings = await fetchAssistantSettings(opts.resolveApiPort())
    // 读不到时：首次按缺省值（开）运行；之后保持现状，不因一次失败改变
    if (settings === null) {
      if (!applied) apply(true)
      return
    }
    apply(settings.global_shortcuts_enabled !== false)
  }

  if (!_ipcRegistered) {
    _ipcRegistered = true
    typedIpcHandle('ambient:shortcut-status', () => ({ ..._status }))
  }

  const onQuit = (): void => {
    globalShortcut.unregisterAll()
  }
  app.on('will-quit', onQuit)

  const unsubSse = opts.onSseEvent?.((payload): void => {
    if (isAssistantSettingsEvent(payload)) void refresh()
  })
  const retryTimer = setInterval(() => void refresh(), SETTINGS_RETRY_INTERVAL_MS)
  retryTimer.unref?.()
  void refresh()

  return (): void => {
    clearInterval(retryTimer)
    unsubSse?.()
    app.removeListener('will-quit', onQuit)
    unregister()
  }
}

export const __testing = {
  reset(): void {
    _status = { enabled: false, needsMe: 'off', quickAdd: 'off' }
    _ipcRegistered = false
  }
}
