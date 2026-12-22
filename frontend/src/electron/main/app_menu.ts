// Mac 菜单栏。带快捷键的自定义条目只用来显示键位：按键仍由界面里的 useShortcut
// （系统级的两条由 global_shortcuts）处理，菜单只响应鼠标和「没有窗口」时的按键。

import {
  app,
  BrowserWindow,
  Menu,
  nativeTheme,
  shell,
  type Input,
  type MenuItemConstructorOptions,
  type WebContents
} from 'electron'

import enCore from '@shared/i18n/locales/en-US/core.json'
import zhCore from '@shared/i18n/locales/zh-CN/core.json'
import { getShortcutById, type ShortcutId } from '@shared/keymap'
import type { MenuAction, MenuNavItem, MenuState } from '@shared/lib/appMenu'

import { revealQuickAccess, type ShortcutStatus } from './global_shortcuts'
import { typedIpcOn } from './ipc/typedHandle'

const DOCS_URL = 'https://mailagent.chenge.ink/101/'

/** 菜单里显示、但由别处处理的键位。 */
const SHOWN_SHORTCUTS = [
  'commandPalette',
  'settings',
  'shortcutHelp',
  'composeNew',
  'generalAgent',
  'tabNew',
  'tabReopen',
  'tabClose',
  'openAiPanel',
  'toggleLocale',
  'navToggle',
  'navBack',
  'navForward',
  'systemNeedsMe',
  'systemQuickAdd'
] as const satisfies readonly ShortcutId[]

type ShownShortcut = (typeof SHOWN_SHORTCUTS)[number]

function specTokens(id: ShownShortcut): string[] {
  return getShortcutById(id)!.spec.split('+')
}

const ACCELERATOR_MODIFIERS: Record<string, string> = {
  cmd: 'Command',
  ctrl: 'Control',
  alt: 'Alt',
  shift: 'Shift'
}

export function acceleratorOf(id: ShownShortcut): string {
  return specTokens(id)
    .map((token) => ACCELERATOR_MODIFIERS[token] ?? token.toUpperCase())
    .join('+')
}

/** 这次按键要不要瞒过菜单。 */
export function hidesFromMenu(
  input: Pick<Input, 'key' | 'code' | 'meta' | 'control' | 'alt' | 'shift'>
): boolean {
  // 不带 ⌘ / ⌃ 的菜单键位只有界面自己的（[、?、⌥G），打字时也绝不能触发菜单。
  if (!input.meta && !input.control) return true
  return SHOWN_SHORTCUTS.some((id) => {
    const tokens = specTokens(id)
    const key = tokens[tokens.length - 1]
    return (
      input.meta === tokens.includes('cmd') &&
      input.control === tokens.includes('ctrl') &&
      input.alt === tokens.includes('alt') &&
      input.shift === tokens.includes('shift') &&
      // 按着 ⌥ 时 key 是变音字符，按键位认字母。
      (input.key.toLowerCase() === key || (input.alt && input.code === `Key${key.toUpperCase()}`))
    )
  })
}

export type MainMenuAction = 'main.quickAdd' | 'main.needsMe' | 'main.docs'

export interface MenuModel {
  state: MenuState
  /** 界面报过状态之后，要进界面执行的条目才可点（配置向导期间不可点）。 */
  ready: boolean
  quickAccess: Pick<ShortcutStatus, 'needsMe' | 'quickAdd'>
}

export function buildMenuTemplate(
  model: MenuModel,
  run: (action: MenuAction | MainMenuAction) => void
): MenuItemConstructorOptions[] {
  const { state, ready, quickAccess } = model
  const text = (state.locale.startsWith('en') ? enCore : zhCore).appMenu
  type Key = keyof typeof text

  const item = (
    key: Key,
    action: MenuAction | MainMenuAction,
    shortcut?: ShownShortcut,
    extra?: MenuItemConstructorOptions
  ): MenuItemConstructorOptions => ({
    id: action,
    label: text[key],
    accelerator: shortcut && acceleratorOf(shortcut),
    enabled: ready,
    click: () => run(action),
    ...extra
  })
  const role = (
    key: Key,
    name: NonNullable<MenuItemConstructorOptions['role']>
  ): MenuItemConstructorOptions => ({ role: name, label: text[key] })
  const separator: MenuItemConstructorOptions = { type: 'separator' }

  const themeItem = (key: Key, theme: MenuState['theme']): MenuItemConstructorOptions =>
    item(key, `theme.${theme}`, undefined, { type: 'radio', checked: state.theme === theme })

  const goItems: MenuItemConstructorOptions[] = []
  for (const group of ['upper', 'main', 'bottom'] satisfies MenuNavItem['group'][]) {
    const entries = state.nav.filter((entry) => entry.group === group)
    if (entries.length === 0) continue
    goItems.push(
      ...entries.map((entry) => ({
        id: `go:${entry.id}`,
        label: entry.label,
        click: () => run(`go:${entry.id}`)
      })),
      separator
    )
  }

  return [
    {
      label: 'MailAgent',
      submenu: [
        role('about', 'about'),
        item('checkUpdate', 'app.checkUpdate'),
        separator,
        item('settings', 'app.settings', 'settings'),
        item('accounts', 'app.accounts'),
        separator,
        role('services', 'services'),
        separator,
        role('hide', 'hide'),
        role('hideOthers', 'hideOthers'),
        role('unhide', 'unhide'),
        separator,
        role('quit', 'quit')
      ]
    },
    {
      label: text.file,
      submenu: [
        item('compose', 'mail.compose', 'composeNew'),
        item('newChat', 'chat.new', 'generalAgent'),
        item('newMatter', 'matter.new', undefined, { enabled: ready && state.mattersEnabled }),
        item('newEvent', 'event.new'),
        item(
          'quickAdd',
          'main.quickAdd',
          quickAccess.quickAdd === 'ok' ? 'systemQuickAdd' : undefined
        ),
        separator,
        item('newTab', 'tab.new', 'tabNew'),
        item('reopenTab', 'tab.reopen', 'tabReopen', { enabled: state.hasClosedTab }),
        item('closeTab', 'tab.close', 'tabClose', { enabled: state.hasActiveTab })
      ]
    },
    {
      label: text.edit,
      submenu: [
        role('undo', 'undo'),
        role('redo', 'redo'),
        item('undoLast', 'edit.undoLast', undefined, { enabled: state.canUndo }),
        separator,
        role('cut', 'cut'),
        role('copy', 'copy'),
        role('paste', 'paste'),
        role('pasteAndMatchStyle', 'pasteAndMatchStyle'),
        role('delete', 'delete'),
        role('selectAll', 'selectAll'),
        separator,
        item('search', 'search.open', 'commandPalette'),
        separator,
        {
          label: text.substitutions,
          submenu: [
            role('showSubstitutions', 'showSubstitutions'),
            separator,
            role('smartQuotes', 'toggleSmartQuotes'),
            role('smartDashes', 'toggleSmartDashes'),
            role('textReplacement', 'toggleTextReplacement')
          ]
        },
        {
          label: text.speech,
          submenu: [role('startSpeaking', 'startSpeaking'), role('stopSpeaking', 'stopSpeaking')]
        }
      ]
    },
    {
      label: text.view,
      submenu: [
        item('showList', 'view.list', 'navToggle', {
          type: 'checkbox',
          checked: state.listShown,
          enabled: state.listToggleable
        }),
        item('showRail', 'view.rail', undefined, { type: 'checkbox', checked: state.railShown }),
        item('toggleAi', 'view.ai', 'openAiPanel'),
        separator,
        themeItem('themeSystem', 'system'),
        themeItem('themeLight', 'light'),
        themeItem('themeDark', 'dark'),
        separator,
        item('toggleLocale', 'view.locale', 'toggleLocale'),
        separator,
        role('reload', 'reload'),
        role('forceReload', 'forceReload'),
        role('devTools', 'toggleDevTools'),
        separator,
        role('actualSize', 'resetZoom'),
        role('zoomIn', 'zoomIn'),
        role('zoomOut', 'zoomOut'),
        separator,
        role('fullscreen', 'togglefullscreen')
      ]
    },
    {
      label: text.go,
      submenu: [
        item('back', 'nav.back', 'navBack', { enabled: ready && state.canBack }),
        item('forward', 'nav.forward', 'navForward', { enabled: ready && state.canForward }),
        separator,
        ...goItems,
        item('needsMe', 'main.needsMe', quickAccess.needsMe === 'ok' ? 'systemNeedsMe' : undefined)
      ]
    },
    {
      label: text.ai,
      submenu: [
        item('askAi', 'view.ai', 'openAiPanel'),
        item('newChat', 'chat.new', 'generalAgent'),
        separator,
        item('decisions', 'go.decisions'),
        item('agentRuns', 'go:agents')
      ]
    },
    {
      role: 'window',
      label: text.window,
      submenu: [
        role('minimize', 'minimize'),
        role('zoom', 'zoom'),
        separator,
        role('front', 'front')
      ]
    },
    {
      role: 'help',
      label: text.help,
      submenu: [
        item('shortcuts', 'help.shortcuts', 'shortcutHelp'),
        item('docs', 'main.docs', undefined, { enabled: true }),
        item('feedback', 'help.feedback'),
        item('diagnostics', 'help.diagnostics')
      ]
    }
  ]
}

const MODIFIER_KEYS = new Set(['Meta', 'Control', 'Alt', 'Shift'])

export interface AppMenu {
  setGlobalShortcutStatus: (status: ShortcutStatus) => void
}

export function registerAppMenu(opts: {
  ensureMainWindow: () => Promise<BrowserWindow | null>
}): AppMenu {
  if (process.platform !== 'darwin') return { setGlobalShortcutStatus: () => {} }

  const model: MenuModel = {
    state: {
      locale: app.getLocale().startsWith('en') ? 'en-US' : 'zh-CN',
      theme: nativeTheme.themeSource,
      nav: [],
      mattersEnabled: false,
      hasActiveTab: false,
      hasClosedTab: false,
      canUndo: false,
      listShown: false,
      listToggleable: false,
      railShown: true,
      canBack: false,
      canForward: false
    },
    ready: false,
    quickAccess: { needsMe: 'off', quickAdd: 'off' }
  }
  // 装着主界面的那个 webContents；窗口关掉或正在重新加载时是 null。
  let mainShell: WebContents | null = null
  let pending: MenuAction | null = null
  let rendered = ''

  const dispatch = (action: MenuAction): void => {
    if (mainShell === null) {
      // 等界面报上状态（说明监听已经挂好）再发。
      pending = action
      void opts.ensureMainWindow()
      return
    }
    const win = BrowserWindow.fromWebContents(mainShell)
    if (win) {
      if (win.isMinimized()) win.restore()
      win.show()
      win.focus()
    }
    mainShell.send('mailagent:menu-action', action)
  }

  const run = (action: MenuAction | MainMenuAction): void => {
    if (action === 'main.docs') void shell.openExternal(DOCS_URL)
    else if (action === 'main.quickAdd') revealQuickAccess('quick-add', opts.ensureMainWindow)
    else if (action === 'main.needsMe') revealQuickAccess('deck', opts.ensureMainWindow)
    else dispatch(action)
  }

  const render = (): void => {
    const next = JSON.stringify(model)
    if (next === rendered) return
    rendered = next
    Menu.setApplicationMenu(Menu.buildFromTemplate(buildMenuTemplate(model, run)))
  }

  const watched = new WeakSet<WebContents>()
  const watch = (contents: WebContents): void => {
    if (watched.has(contents)) return
    watched.add(contents)
    // 重新加载后页面要重新挂监听，挂好前不能发。
    contents.on('did-navigate', () => {
      if (mainShell === contents) mainShell = null
    })
    contents.once('destroyed', () => {
      if (mainShell !== null && mainShell !== contents) return
      mainShell = null
      model.state = {
        ...model.state,
        hasActiveTab: false,
        hasClosedTab: false,
        canUndo: false,
        listShown: false,
        listToggleable: false,
        canBack: false,
        canForward: false
      }
      render()
    })
  }

  typedIpcOn('menu:state', (event, state) => {
    mainShell = event.sender
    watch(event.sender)
    model.state = state
    model.ready = true
    render()
    if (pending !== null) {
      event.sender.send('mailagent:menu-action', pending)
      pending = null
    }
  })

  // setIgnoreMenuShortcuts 在页面没有处理按键、按键回到主进程时生效（macOS）。
  app.on('web-contents-created', (_event, contents) => {
    contents.on('before-input-event', (_e, input) => {
      // 单按修饰键不改：上一个按键可能还没从页面回来。
      if (input.type !== 'keyDown' || MODIFIER_KEYS.has(input.key)) return
      contents.setIgnoreMenuShortcuts(hidesFromMenu(input))
    })
  })

  render()

  return {
    setGlobalShortcutStatus: ({ needsMe, quickAdd }) => {
      model.quickAccess = { needsMe, quickAdd }
      render()
    }
  }
}
