// 应用图标切换。macOS 换程序坞图标，Windows / Linux 换窗口图标。
//
// dock.setIcon 只在进程运行期间有效，退出后程序坞会画回安装包自带的图标。退出后的图标由
// native/dock-tile 里的插件负责：它读这里写进系统偏好的 id，收到通知就重画。

import { app, BrowserWindow, nativeImage, systemPreferences } from 'electron'
import { join } from 'path'

import { DEFAULT_APP_ICON, isAppIconId, type AppIconId } from '@shared/lib/appIcons'

import { readSettings, writeSettings } from './appearance'
import { typedIpcOn } from './ipc/typedHandle'
import { mainDirname } from './lib/esm-paths'

/** 和 native/dock-tile/DockTilePlugin.m 里的同名常量一致。 */
export const APP_ICON_DEFAULTS_KEY = 'appIcon'
export const APP_ICON_CHANGED_NOTIFICATION = 'ink.chenge.mailagent.appIconChanged'

function iconImage(id: AppIconId): Electron.NativeImage {
  const dir = app.isPackaged
    ? join(process.resourcesPath, 'app-icons')
    : join(mainDirname, '../../build/app-icons')
  return nativeImage.createFromPath(join(dir, `${id}.png`))
}

function applyAppIcon(id: AppIconId): void {
  const image = iconImage(id)
  if (image.isEmpty()) {
    console.warn('[app-icon] 图标文件读不到:', id)
    return
  }
  if (process.platform === 'darwin') app.dock?.setIcon(image)
  else for (const win of BrowserWindow.getAllWindows()) win.setIcon(image)
}

/** 在建第一个窗口之前调用。 */
export function bootAppIcon(): void {
  const { appIcon } = readSettings()
  // 开发版的程序坞默认是 Electron 自己的图标，所以默认款也要设一次。
  if (appIcon !== DEFAULT_APP_ICON || !app.isPackaged) applyAppIcon(appIcon)

  if (process.platform !== 'darwin') {
    app.on('browser-window-created', (_evt, win) => {
      const { appIcon: current } = readSettings()
      if (current !== DEFAULT_APP_ICON) win.setIcon(iconImage(current))
    })
  }

  typedIpcOn('appearance:appIcon', (_evt, id: unknown) => {
    if (!isAppIconId(id) || id === readSettings().appIcon) return
    writeSettings({ appIcon: id })
    applyAppIcon(id)
    if (process.platform === 'darwin' && app.isPackaged) {
      systemPreferences.setUserDefault(APP_ICON_DEFAULTS_KEY, 'string', id)
      systemPreferences.postNotification(APP_ICON_CHANGED_NOTIFICATION, {}, true)
    }
  })
}
