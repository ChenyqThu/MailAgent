// 应用图标切换：保存、换图、通知程序坞插件、启动时恢复。

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const h = vi.hoisted(() => ({
  userData: '',
  isPackaged: true,
  ipc: new Map<string, (evt: unknown, ...args: unknown[]) => void>(),
  setDockIcon: vi.fn(),
  setUserDefault: vi.fn(),
  postNotification: vi.fn(),
  windows: [] as { setIcon: ReturnType<typeof vi.fn> }[],
  onCreated: undefined as ((evt: unknown, win: unknown) => void) | undefined
}))

vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return h.isPackaged
    },
    getPath: () => h.userData,
    dock: { setIcon: h.setDockIcon },
    on: (_event: string, fn: typeof h.onCreated) => {
      h.onCreated = fn
    }
  },
  BrowserWindow: { getAllWindows: () => h.windows },
  ipcMain: { on: (channel: string, fn: never) => h.ipc.set(channel, fn), handle: vi.fn() },
  nativeImage: { createFromPath: (path: string) => ({ path, isEmpty: () => false }) },
  nativeTheme: { shouldUseDarkColors: false },
  systemPreferences: { setUserDefault: h.setUserDefault, postNotification: h.postNotification }
}))

const realPlatform = process.platform
let settingsFile: string

async function boot(platform: NodeJS.Platform, saved?: object): Promise<(id: unknown) => void> {
  Object.defineProperty(process, 'platform', { value: platform })
  if (saved) writeFileSync(settingsFile, JSON.stringify(saved))
  vi.resetModules()
  const { bootAppIcon } = await import('../../src/electron/main/app_icon')
  bootAppIcon()
  return (id) => h.ipc.get('appearance:appIcon')!({}, id)
}

beforeEach(() => {
  h.userData = mkdtempSync(join(tmpdir(), 'app-icon-'))
  settingsFile = join(h.userData, 'appearance.json')
  h.isPackaged = true
  h.windows = [{ setIcon: vi.fn() }]
  h.onCreated = undefined
  Object.defineProperty(process, 'resourcesPath', { value: '/res', configurable: true })
  vi.clearAllMocks()
})

afterEach(() => {
  rmSync(h.userData, { recursive: true, force: true })
  Object.defineProperty(process, 'platform', { value: realPlatform })
})

describe('macOS', () => {
  test('选图标后立即换程序坞图标，记住选择，并通知插件', async () => {
    const select = await boot('darwin', { themeMode: 'dark', surface: 'solid' })
    expect(h.setDockIcon).not.toHaveBeenCalled()

    select('plush')

    expect(h.setDockIcon.mock.calls[0][0].path).toBe('/res/app-icons/plush.png')
    expect(JSON.parse(readFileSync(settingsFile, 'utf8'))).toEqual({
      themeMode: 'dark',
      surface: 'solid',
      appIcon: 'plush'
    })
    expect(h.setUserDefault).toHaveBeenCalledWith('appIcon', 'string', 'plush')
    expect(h.postNotification).toHaveBeenCalledTimes(1)
  })

  test('重启后恢复上次的选择，每个窗口启动时重报同一个值不再触发', async () => {
    const select = await boot('darwin', { appIcon: 'pixel' })
    expect(h.setDockIcon.mock.calls[0][0].path).toBe('/res/app-icons/pixel.png')

    select('pixel')
    expect(h.setDockIcon).toHaveBeenCalledTimes(1)
    expect(h.postNotification).not.toHaveBeenCalled()
  })

  test('能换回经典款', async () => {
    const select = await boot('darwin', { appIcon: 'pixel' })
    select('classic')
    expect(h.setDockIcon.mock.lastCall![0].path).toBe('/res/app-icons/classic.png')
    expect(h.setUserDefault).toHaveBeenCalledWith('appIcon', 'string', 'classic')
  })

  test('不认识的值不处理，存坏了就用经典款', async () => {
    const select = await boot('darwin', { appIcon: '../../etc' })
    select('../secret')
    select(null)
    expect(h.setDockIcon).not.toHaveBeenCalled()
  })

  test('开发版不写系统偏好', async () => {
    h.isPackaged = false
    const select = await boot('darwin')
    select('ocean')
    expect(h.setDockIcon.mock.lastCall![0].path).toMatch(/build\/app-icons\/ocean\.png$/)
    expect(h.setUserDefault).not.toHaveBeenCalled()
  })
})

test('Windows 换已有窗口和之后新开的窗口', async () => {
  const select = await boot('win32')
  const later = { setIcon: vi.fn() }
  h.onCreated!({}, later)
  expect(later.setIcon).not.toHaveBeenCalled()

  select('dusk')
  expect(h.windows[0].setIcon).toHaveBeenCalledTimes(1)
  h.onCreated!({}, later)
  expect(later.setIcon.mock.calls[0][0].path).toContain('dusk.png')
  expect(h.setDockIcon).not.toHaveBeenCalled()
})
