// @vitest-environment happy-dom
// Mac 菜单栏：结构、按键归属、动作投递。

import type { MenuItemConstructorOptions } from 'electron'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  appListeners: new Map<string, (...args: unknown[]) => void>(),
  ipcListeners: new Map<string, (...args: unknown[]) => void>(),
  setApplicationMenu: vi.fn(),
  openExternal: vi.fn(async () => undefined),
  revealQuickAccess: vi.fn(),
  fromWebContents: vi.fn()
}))

vi.mock('electron', () => ({
  app: {
    getLocale: () => 'zh-CN',
    on: (event: string, cb: (...args: unknown[]) => void) => mocks.appListeners.set(event, cb)
  },
  BrowserWindow: { fromWebContents: mocks.fromWebContents },
  Menu: {
    buildFromTemplate: (template: unknown) => template,
    setApplicationMenu: mocks.setApplicationMenu
  },
  nativeTheme: { themeSource: 'system' },
  shell: { openExternal: mocks.openExternal },
  ipcMain: {
    on: (channel: string, cb: (...args: unknown[]) => void) => mocks.ipcListeners.set(channel, cb),
    handle: vi.fn()
  }
}))

vi.mock('../../src/electron/main/global_shortcuts', () => ({
  revealQuickAccess: mocks.revealQuickAccess
}))

import {
  acceleratorOf,
  buildMenuTemplate,
  hidesFromMenu,
  registerAppMenu,
  type MenuModel
} from '../../src/electron/main/app_menu'
import { MENU_ACTION_HANDLERS } from '../../src/shared/components/command/useAppMenu'
import type { MenuState } from '../../src/shared/lib/appMenu'
import { NAV_ENTRIES } from '../../src/shared/navigation/registry'

const STATE: MenuState = {
  locale: 'zh-CN',
  theme: 'dark',
  nav: [
    { id: 'mail.inbox', label: '邮件', group: 'upper' },
    { id: 'today', label: '今天', group: 'main' },
    { id: 'settings', label: '设置', group: 'bottom' }
  ],
  mattersEnabled: true,
  hasActiveTab: false,
  hasClosedTab: false,
  canUndo: false,
  listShown: true,
  listToggleable: true,
  railShown: true,
  canBack: false,
  canForward: false
}

const MODEL: MenuModel = {
  state: STATE,
  ready: true,
  quickAccess: { needsMe: 'ok', quickAdd: 'failed' }
}

function flatten(items: MenuItemConstructorOptions[]): MenuItemConstructorOptions[] {
  return items.flatMap((item) => [
    item,
    ...(Array.isArray(item.submenu) ? flatten(item.submenu) : [])
  ])
}

function byId(
  template: MenuItemConstructorOptions[],
  id: string
): MenuItemConstructorOptions | undefined {
  return flatten(template).find((item) => item.id === id)
}

function click(item: MenuItemConstructorOptions | undefined): void {
  ;(item!.click as () => void)()
}

describe('menu template', () => {
  it.each([
    ['zh-CN', ['MailAgent', '文件', '编辑', '显示', '前往', 'AI', '窗口', '帮助']],
    ['en-US', ['MailAgent', 'File', 'Edit', 'View', 'Go', 'AI', 'Window', 'Help']]
  ])('has eight groups in %s', (locale, labels) => {
    const template = buildMenuTemplate({ ...MODEL, state: { ...STATE, locale } }, vi.fn())
    expect(template.map((item) => item.label)).toEqual(labels)
  })

  it('labels every item', () => {
    for (const item of flatten(buildMenuTemplate(MODEL, vi.fn()))) {
      if (item.type !== 'separator') expect(item.label, JSON.stringify(item)).toBeTruthy()
    }
  })

  it('sends only actions that something handles', () => {
    const run = vi.fn()
    flatten(
      buildMenuTemplate(
        {
          ...MODEL,
          state: {
            ...STATE,
            nav: NAV_ENTRIES.map((entry) => ({ id: entry.id, label: entry.id, group: 'main' }))
          }
        },
        run
      )
    )
      .filter((item) => item.click)
      .forEach(click)

    const handled = new Set([
      ...Object.keys(MENU_ACTION_HANDLERS),
      ...NAV_ENTRIES.map((entry) => `go:${entry.id}`),
      'main.quickAdd',
      'main.needsMe',
      'main.docs'
    ])
    const sent: string[] = run.mock.calls.map((call) => call[0])
    expect(sent.filter((action) => !handled.has(action))).toEqual([])
    expect(Object.keys(MENU_ACTION_HANDLERS).filter((action) => !sent.includes(action))).toEqual([])
  })

  it('puts back and forward first in the Go menu and follows the history', () => {
    const template = buildMenuTemplate({ ...MODEL, state: { ...STATE, canBack: true } }, vi.fn())
    const go = template[4].submenu as MenuItemConstructorOptions[]
    expect(go.slice(0, 2).map((item) => item.id)).toEqual(['nav.back', 'nav.forward'])
    expect(byId(template, 'nav.back')).toMatchObject({ enabled: true, accelerator: 'Command+[' })
    expect(byId(template, 'nav.forward')).toMatchObject({
      enabled: false,
      accelerator: 'Command+]'
    })
  })

  it('checks 显示主菜单 while the main menu is shown', () => {
    const item = (railShown: boolean): MenuItemConstructorOptions | undefined =>
      byId(buildMenuTemplate({ ...MODEL, state: { ...STATE, railShown } }, vi.fn()), 'view.rail')
    expect(item(true)).toMatchObject({ label: '显示主菜单', type: 'checkbox', checked: true })
    expect(item(false)?.checked).toBe(false)
  })

  it('reflects theme and tab state', () => {
    const template = buildMenuTemplate(MODEL, vi.fn())
    expect(byId(template, 'theme.dark')?.checked).toBe(true)
    expect(byId(template, 'theme.light')?.checked).toBe(false)
    expect(byId(template, 'tab.close')?.enabled).toBe(false)
    expect(byId(template, 'tab.reopen')?.enabled).toBe(false)
    expect(byId(template, 'edit.undoLast')?.enabled).toBe(false)
  })

  it('shows global hotkeys only when they are registered', () => {
    const template = buildMenuTemplate(MODEL, vi.fn())
    expect(byId(template, 'main.needsMe')?.accelerator).toBe('Control+Alt+Command+M')
    expect(byId(template, 'main.quickAdd')?.accelerator).toBeUndefined()
  })
})

const key = (
  k: string,
  mods: Partial<Record<'meta' | 'control' | 'alt' | 'shift', boolean>> = {},
  code = ''
): Parameters<typeof hidesFromMenu>[0] => ({
  key: k,
  code,
  meta: false,
  control: false,
  alt: false,
  shift: false,
  ...mods
})

describe('keys the page owns', () => {
  it('takes accelerators from the keymap', () => {
    expect(acceleratorOf('tabReopen')).toBe('Shift+Command+T')
    expect(acceleratorOf('settings')).toBe('Command+,')
  })

  it.each([
    key('n', { meta: true }),
    key('w', { meta: true }),
    key('k', { meta: true }),
    key(',', { meta: true }),
    key('T', { meta: true, shift: true }),
    key('[', {}),
    key('[', { meta: true }),
    key(']', { meta: true }),
    key('?', { shift: true }),
    key('©', { alt: true }, 'KeyG')
  ])('hides $key from the menu', (input) => {
    expect(hidesFromMenu(input)).toBe(true)
  })

  it.each([
    key('q', { meta: true }),
    key('h', { meta: true }),
    key('h', { meta: true, alt: true }, 'KeyH'),
    key('m', { meta: true }),
    key('c', { meta: true }),
    key('v', { meta: true }),
    key('z', { meta: true }),
    key('z', { meta: true, shift: true }),
    key('r', { meta: true }),
    key('f', { meta: true, control: true })
  ])('leaves $key to the menu', (input) => {
    expect(hidesFromMenu(input)).toBe(false)
  })
})

function fakeContents(): {
  send: ReturnType<typeof vi.fn>
  on: ReturnType<typeof vi.fn>
  once: ReturnType<typeof vi.fn>
  setIgnoreMenuShortcuts: ReturnType<typeof vi.fn>
  emit: (event: string, ...args: unknown[]) => void
} {
  const listeners = new Map<string, (...args: unknown[]) => void>()
  const listen = vi.fn((event: string, cb: (...args: unknown[]) => void) => {
    listeners.set(event, cb)
  })
  return {
    send: vi.fn(),
    on: listen,
    once: listen,
    setIgnoreMenuShortcuts: vi.fn(),
    emit: (event, ...args) => listeners.get(event)?.(...args)
  }
}

describe('registerAppMenu', () => {
  const platform = process.platform
  const setPlatform = (value: NodeJS.Platform): void => {
    Object.defineProperty(process, 'platform', { value, configurable: true })
  }
  afterAll(() => setPlatform(platform))

  const ensureMainWindow = vi.fn(async () => null)
  const win = {
    isMinimized: () => false,
    restore: vi.fn(),
    show: vi.fn(),
    focus: vi.fn()
  }
  const template = (): MenuItemConstructorOptions[] => mocks.setApplicationMenu.mock.lastCall![0]
  const report = (sender: unknown, state: MenuState = STATE): void =>
    mocks.ipcListeners.get('menu:state')!({ sender }, state)

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.fromWebContents.mockReturnValue(win)
    setPlatform('darwin')
    registerAppMenu({ ensureMainWindow })
  })

  it('keeps window actions disabled until the main window reports', () => {
    expect(byId(template(), 'mail.compose')?.enabled).toBe(false)
    report(fakeContents())
    expect(byId(template(), 'mail.compose')?.enabled).toBe(true)
  })

  it('sends to the open window', () => {
    const contents = fakeContents()
    report(contents)
    click(byId(template(), 'mail.compose'))
    expect(contents.send).toHaveBeenCalledWith('mailagent:menu-action', 'mail.compose')
    expect(win.focus).toHaveBeenCalled()
    expect(ensureMainWindow).not.toHaveBeenCalled()
  })

  it('opens a window first, then sends once it reports', () => {
    const closed = fakeContents()
    report(closed, { ...STATE, hasClosedTab: true })
    closed.emit('destroyed')
    expect(byId(template(), 'tab.reopen')?.enabled).toBe(false)

    click(byId(template(), 'mail.compose'))
    expect(ensureMainWindow).toHaveBeenCalledTimes(1)
    expect(closed.send).not.toHaveBeenCalled()

    const opened = fakeContents()
    report(opened)
    report(opened)
    expect(opened.send.mock.calls).toEqual([['mailagent:menu-action', 'mail.compose']])
  })

  it('waits for the page again after a reload', () => {
    const contents = fakeContents()
    report(contents)
    contents.emit('did-navigate')
    click(byId(template(), 'mail.compose'))
    expect(contents.send).not.toHaveBeenCalled()
    report(contents)
    expect(contents.send).toHaveBeenCalledTimes(1)
  })

  it('decides per keystroke whether the menu sees it', () => {
    const contents = fakeContents()
    mocks.appListeners.get('web-contents-created')!({}, contents)
    const press = (input: object): void =>
      contents.emit('before-input-event', {}, { type: 'keyDown', ...input })

    press(key('n', { meta: true }))
    press(key('Meta', { meta: true }))
    contents.emit('before-input-event', {}, { type: 'keyUp', ...key('n') })
    press(key('q', { meta: true }))
    expect(contents.setIgnoreMenuShortcuts.mock.calls).toEqual([[true], [false]])
  })

  it('opens the docs without a window', () => {
    click(byId(template(), 'main.docs'))
    expect(mocks.openExternal).toHaveBeenCalledWith('https://mailagent.chenge.ink/101/')
    expect(ensureMainWindow).not.toHaveBeenCalled()
  })

  it('does nothing outside macOS', () => {
    vi.clearAllMocks()
    mocks.appListeners.clear()
    setPlatform('win32')
    registerAppMenu({ ensureMainWindow }).setGlobalShortcutStatus({
      enabled: true,
      needsMe: 'ok',
      quickAdd: 'ok'
    })
    expect(mocks.setApplicationMenu).not.toHaveBeenCalled()
    expect(mocks.appListeners.size).toBe(0)
  })
})
