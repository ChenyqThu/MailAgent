/**
 * Electron IPC handlers for the Microsoft Teams Bridge:
 * teams:status, teams:login, teams:logout, teams:pause, teams:resume,
 * teams:cleanupLegacy, teams:setEnabled.
 */
import { BrowserWindow, ipcMain } from 'electron'

import { TEAMS_IPC } from '@shared/lib/ipcChannels'
import type { TeamsIpcStatus } from '@shared/teamsBridgeContract'

import { getTeamsBridgeManager, type TeamsBridgeManager } from '../teams_bridge_manager'

function broadcastStatus(status: TeamsIpcStatus): void {
  try {
    for (const win of BrowserWindow.getAllWindows()) {
      if (win.isDestroyed()) continue
      win.webContents.send(TEAMS_IPC.statusChanged, status)
    }
  } catch {
    /* ignore window teardown races */
  }
}

export function registerTeamsHandlers(mgr: TeamsBridgeManager = getTeamsBridgeManager()): () => void {
  const unsubscribe = mgr.onStatusChanged((status) => {
    broadcastStatus(status)
  })

  ipcMain.handle(TEAMS_IPC.status, async () => mgr.getStatus())
  ipcMain.handle(TEAMS_IPC.login, async () => mgr.login())
  ipcMain.handle(TEAMS_IPC.logout, async () => mgr.logout())
  ipcMain.handle(TEAMS_IPC.pause, async () => mgr.pause())
  ipcMain.handle(TEAMS_IPC.resume, async () => mgr.resume())
  ipcMain.handle(TEAMS_IPC.cleanupLegacy, async () => mgr.cleanupLegacy())
  ipcMain.handle(TEAMS_IPC.setEnabled, async (_evt, enabled: unknown) => {
    if (typeof enabled !== 'boolean') {
      return {
        ok: false,
        error: { code: 'INVALID_INPUT', message: 'enabled must be a boolean' }
      }
    }
    return mgr.setEnabled(enabled)
  })

  return unsubscribe
}
