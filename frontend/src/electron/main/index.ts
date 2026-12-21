import { app, shell, BrowserWindow, dialog, Menu } from 'electron'
import { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import { typedIpcHandle, typedIpcOn } from './ipc/typedHandle'
import {
  applyNativeSurface,
  bootNativeTheme,
  getPersistedSurface,
  registerAppearanceIpc,
  surfaceWindowOptions
} from './appearance'
import { registerCliLifecycle } from './cli_runner'
import {
  configureBackendBridgeHooks,
  readDbIntegrityFailure,
  registerBackendLifecycle,
  registerBackendQuitDrain,
  registerBackendQuitHook,
  registerBackendStopHook,
  resolveApiPort
} from './backend_lifecycle'
import { getDavMailManager } from './davmail_manager'
import { finishPendingWorkBeforeQuit } from './quit_drain'
import { watchEnvClear } from './secret_clear'
import { registerDavmailManagedHandlers } from './handlers/davmail_managed'
import { registerTeamsHandlers } from './handlers/teams'
import { getTeamsBridgeManager } from './teams_bridge_manager'
import { getLocalApiToken } from './local_token'
import { registerEmbeddedBrowser, type EmbeddedBrowserController } from './embedded_browser'
// chat-panel P4 Phase 02 — pure port resolver (config.ts only type-imports `ai`,
// so this static import does NOT pull the heavy AI SDK chunk into the main bundle).
import { resolveAiGatewayPort } from '../../ai-gateway/config'
import { describeDbLocation } from './db'
import { confirmEmptyDbStart, explainDbFallback } from './db_location_notice'
import { detectUserState } from './onboarding/detect'
import { registerOnboardingHandlers } from './handlers/onboarding'
import { registerFeedbackHandlers } from './handlers/feedback'
import { DETACHED_WINDOW, LAUNCH_ID, MAIN_WINDOW, ONBOARDING_WINDOW } from './lib/window-config'
import { registerEmailHandlers } from './handlers/email'
import { registerAttachmentHandlers } from './handlers/attachment'
import { registerNlSearchHandlers } from './handlers/nl_search'
import { registerComposeRewriteHandlers } from './handlers/compose_rewrite'
import { registerChatLocalBridge } from './chat_local_bridge'
import { getChatDb } from './chat_db'
import { startEventsBridge, onSseEvent } from './events_bridge'
// task 08-20-notification-center M2 批 B4 — 通知中心 macOS 原生通知 fanout
// (critical / action_required 档上系统通知; 水位=注册时刻, 存量未读不弹)。
import {
  registerNotificationFanout,
  registerNotificationSystemHandlers
} from './notification_fanout'
import { registerDraftHandlers } from './handlers/draft'
import { registerAdminHandlers } from './handlers/admin'
import { registerCalendarHandlers } from './handlers/calendar'
import {
  onSettingsChanged,
  readSettings,
  registerSettingsHandlers,
  updateSettingsPatch
} from './handlers/settings'
import { registerGlobalShortcuts } from './global_shortcuts'
import { registerPresence } from './presence'
import { registerTray } from './tray'
import { registerComputerUseOverlay } from './computer_use_overlay'
import { registerNotionAgentHandlers } from './handlers/notion_agent'
// task 08-20 — Notion OAuth 授权内核 (loopback 回调 + exchange 代理换 token +
// data source 库发现 + NOTION_OAUTH_ENV_KEYS 原子写)。token 明文永不过 renderer IPC。
import { registerNotionOauthHandlers } from './notion_oauth'
// Sprint 8 §2.2 — electron-updater bridge (auto-updater state + IPC).
import { registerUpdaterHandlers } from './handlers/updater'
// Sprint 18 §PR B — repo-root .env read/write (env:get/:set) + pm2 restart
// bridge (services:restart/:status). Settings tabs use env:set on blur to
// persist managed keys to the Python-side .env, then surface RestartBanner
// (PR E) that calls services:restart('mail-sync').
import { registerEnvHandlers } from './handlers/env'
import { registerServicesHandlers } from './handlers/services'
// Sprint 19 — Load 项目根 .env into process.env BEFORE any module (chat/config,
// llm flags 等) reads it. electron-vite 不 auto-load 项目根 .env, env-handler
// 是给 Settings UI read/write 的另一条路径, 跟启动 env 注入是两件事. 详见
// lib/dotenv-bootstrap.ts header. 已 export 的 process.env 优先, 不被覆盖.
import { bootstrapDotenv } from './lib/dotenv-bootstrap'
// 已装用户兜底: .env 存在但缺 MAILAGENT_CLI_API_KEY (老 onboarding 没生成) →
// 补生成一次, 否则所有 CLI 写命令被 require_auth 以 E_AUTH_FAILED 拒绝。幂等;
// .env 不存在 (全新用户) 不动, 由 onboarding 写完核心配置后补。见 lib/cli-api-key。
import { ensureCliApiKey } from './lib/cli-api-key'
// 打包首次运行 seed 出厂 prompt 模板 → userData/prompts (后端 LLM 默认读它)。见 lib/seed-prompts。
import { seedPromptTemplatesIfNeeded } from './lib/seed-prompts'
// ESM-safe __dirname/require 单源 (main 是 ESM bundle; provider-registry epic 的
// lazy import 让 rollup 分包后 electron-vite 不再注入 CJS shim banner, 裸
// __dirname/require 会在运行时 ReferenceError 直接 startup 死)。🔴 必须保持这条
// 静态 import — 它把 esm-paths 钉进 entry chunk, mainDirname 才恒等于 out/main。
import { mainDirname, requireFromMain } from './lib/esm-paths'
// Sprint 19 island F6 — mailagent:// deeplink (灵动岛 open_mail/open_notion →
// 打开前端对应邮件/视图). 解析 + cold-start buffer 在 ./deeplink.
import { dispatchDeeplink, extractDeeplinkFromArgv, setDeeplinkSink } from './deeplink'
// 资料库（task 09-03 P1-L5）：两个 IPC（openPath / showInFolder）+ `libpreview://` 预览协议
// （design §2.6：HTML 按浏览器语义渲染，走真实协议响应而不是 srcdoc，才能不继承 renderer 的
// CSP）。scheme 注册必须早于 whenReady，见 registerLibraryPreviewScheme 注释。
import { registerLibraryHandlers } from './handlers/library'
import {
  installLibraryPreviewProtocol,
  registerLibraryPreviewScheme
} from './library_preview_protocol'

bootstrapDotenv()
ensureCliApiKey()
// 🔴 Electron 硬约束：privileged scheme 只能在 app ready 之前登记。
registerLibraryPreviewScheme()

// F6 — 注册 mailagent:// custom protocol scheme. dev 模式 (electron-vite 跑
// electron 二进制) 需带 execPath + script path, 否则系统注册的是 Electron.app 而非
// 项目脚本. 生产模式 electron-builder.yml `protocols:` 已声明, 系统装 .app 时注册,
// 这里 setAsDefaultProtocolClient 是 runtime 兜底/dev 用.
if (is.dev && process.platform === 'win32' && process.argv.length >= 2) {
  app.setAsDefaultProtocolClient('mailagent', process.execPath, [process.argv[1]])
} else {
  app.setAsDefaultProtocolClient('mailagent')
}

// macOS 唤起 deeplink 走 open-url (不经 argv). 冷启动时 app 未 ready 也会触发 —
// dispatchDeeplink 内部 buffer 到 sink (whenReady 后注册) 再 flush.
app.on('open-url', (event, url) => {
  event.preventDefault()
  dispatchDeeplink(url)
})

// 邮件正文渲染在 <iframe srcdoc sandbox="allow-same-origin">。DOMPurify 已剥掉
// <a target>，所以正文里的链接点击是在 **iframe 子框架内原地导航** —— 既不触发
// setWindowOpenHandler (那只管 window.open / target=_blank)，又会被页面 CSP
// (default-src 'self') 挡成空白页 (用户报告: 点链接后正文变空白)。will-frame-
// navigate 覆盖所有框架(含 iframe): 子框架要导航到外部 scheme 时拦下, 改用系统
// 默认浏览器 / 邮件客户端打开。主框架(isMainFrame)导航不碰 —— dev HMR reload /
// 应用自身路由都走主框架, 误拦会破坏热重载。
// msteams: 日历 Join 按钮的 Teams deeplink (阶段2·2.5), 与 https 同级放行 —
// 邮件正文里的 msteams:// 链接同样交系统打开 (等价 mailto/tel 的外部协议语义)。
function isExternalNavUrl(url: string): boolean {
  return /^(?:https?|mailto|tel|callto|sms|msteams):/i.test(url)
}

function attachExternalLinkGuard(contents: Electron.WebContents): void {
  contents.on('will-frame-navigate', (event) => {
    if (!event.isMainFrame && isExternalNavUrl(event.url)) {
      event.preventDefault()
      void shell.openExternal(event.url)
    }
  })
}

// Win/Linux deeplink 走二次启动 argv. single-instance lock 防多开 + 把 argv 里的
// url 转给已有实例. macOS 不依赖这条 (用 open-url), 但加上无害 + 防 macOS 多开.
// dev 模式跳过 (electron-vite restart 会触发多实例, lock 会误杀热重载).
if (!is.dev) {
  const gotLock = app.requestSingleInstanceLock()
  if (!gotLock) {
    app.quit()
  } else {
    app.on('second-instance', (_event, argv) => {
      const url = extractDeeplinkFromArgv(argv)
      if (url) dispatchDeeplink(url)
      void ensureMainWindow()
    })
  }
}

// macOS menu bar + Dock label needs to be set BEFORE app.whenReady() —
// otherwise the menu reads from the Electron binary's Info.plist
// (CFBundleName="Electron") instead of our product name. Production builds
// (electron-builder, productName=MailAgent) already get this right via the
// signed .app bundle's Info.plist; this fixes the dev experience.
app.setName('MailAgent')

let primaryWindow: BrowserWindow | null = null

async function ensureMainWindow(): Promise<BrowserWindow | null> {
  if (primaryWindow && !primaryWindow.isDestroyed()) {
    if (primaryWindow.isMinimized()) primaryWindow.restore()
    primaryWindow.show()
    primaryWindow.focus()
    return primaryWindow
  }
  return createWindow()
}

function createWindow(opts: { onboarding?: boolean } = {}): BrowserWindow {
  // onboarding 模式: 用 ?onboarding=1 query 让 renderer main.tsx 渲染配置向导而非主 App
  // (复用 popout 的 ?popout=1 query 同款机制)。完成后 onboarding:complete 会 reload 去掉它。
  // V2.1 3c-3: 透传 serve-api 端口给 renderer —— ChatRuntime 的 loopback baseUrl
  // 端口须 = serve-api 实际端口 = chat_local_bridge webRequest filter 端口 (三者
  // 同源 resolveApiPort)；renderer 进程无 process.env，故经 `?apiPort=` 注入。
  const params = new URLSearchParams({ apiPort: String(resolveApiPort()), launchId: LAUNCH_ID })
  if (opts.onboarding) params.set('onboarding', '1')
  // S3 — the embedded AI SDK Gateway always starts (the ONLY chat engine); hand the
  // renderer its loopback port the same way as apiPort (the gateway binds the same
  // deterministic resolveAiGatewayPort()).
  params.set('aiGatewayPort', String(resolveAiGatewayPort()))
  const search = params.toString()
  // onboarding 向导用固定小窗 (768×640, 不可缩放, 居中); 主 App 用 1280×800。
  // 尺寸常量集中在 lib/window-config (reloadToMain 进主界面时也据此恢复, 防漂移)。
  // titleBarStyle 两者都保持 hiddenInset (OS 画红绿灯)。
  const dims = opts.onboarding ? ONBOARDING_WINDOW : MAIN_WINDOW
  const mainWindow = new BrowserWindow({
    width: dims.width,
    height: dims.height,
    minWidth: dims.minWidth,
    minHeight: dims.minHeight,
    resizable: !opts.onboarding,
    center: opts.onboarding ? true : undefined,
    show: false,
    title: 'MailAgent',
    titleBarStyle: 'hiddenInset',
    // 顶栏 36→44 (08-27 标签工作区) 后 OS 默认 inset 的红绿灯偏上;
    // 按钮高 12px, 垂直居中 44px 栏 ⇒ y = (44 − 12) / 2 = 16, x 保持默认横距。
    trafficLightPosition: { x: 7, y: 16 },
    // 主题 v2 — frosted 时由 OS 提供整窗唯一一层重模糊 (macOS vibrancy /
    // Win11 acrylic), 用持久化 surface 让首帧免闪; solid / Linux / Win10
    // 由 surfaceWindowOptions 给不透明锚。🔴 frosted 路径不能出现任何
    // backgroundColor (含本对象字面量里的) — 非 transparent 窗口会丢弃
    // alpha, 不透明底直接盖死 vibrancy (真机「零透明」)。onboarding 向导
    // 窗保持不透明 (.ob 自带不透明底, 不必引入透明窗复杂度)。
    ...(opts.onboarding ? { backgroundColor: '#0E1013' } : surfaceWindowOptions()),
    webPreferences: {
      // electron-vite outputs the preload bundle as `.mjs` (ESM); Electron 28+
      // loads .mjs preloads natively. Sprint 1 hardcoded `.js` and the file
      // never existed → preload silently failed to load → window.electron
      // was undefined → every IPC call from Sprint 2 onward threw
      // "ipcRenderer.invoke missing — preload not loaded".
      preload: join(mainDirname, '../preload/index.mjs'),
      sandbox: false
    }
  })

  mainWindow.on('ready-to-show', () => {
    mainWindow.show()
    // 主题 v2 — 用持久化 surface 应用一次原生材质 + 回写 vibrancyState
    // (防首帧闪 / 兜底 renderer 侧 applySurface 腿)。onboarding 窗不开。
    if (!opts.onboarding) applyNativeSurface(mainWindow, getPersistedSurface())
    if (is.dev) {
      // Open devtools so renderer-side errors are visible without Cmd+Opt+I.
      // Detached panel keeps the inbox layout undisturbed.
      mainWindow.webContents.openDevTools({ mode: 'detach' })
    }
  })

  // Forward renderer console errors to the main process stdout so they
  // show up in `pnpm dev`'s log even without devtools open. Sprint 7 will
  // route these into a proper renderer-log panel; for Sprint 2 stdout is
  // good enough to catch React render exceptions.
  mainWindow.webContents.on('console-message', (event) => {
    const { level, message, sourceId, lineNumber } = event
    if (level === 'error' || level === 'warning') {
      console.error(`[renderer:${level}] ${message}\n  at ${sourceId}:${lineNumber}`)
    }
  })
  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    console.error(`[renderer GONE] reason=${details.reason} exitCode=${details.exitCode}`)
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })
  // 正文 iframe 内链接点击 → 默认浏览器 (见 attachExternalLinkGuard 注释)。
  attachExternalLinkGuard(mainWindow.webContents)

  mainWindow.on('closed', () => {
    if (primaryWindow === mainWindow) {
      primaryWindow = null
    }
  })

  if (!opts.onboarding) {
    primaryWindow = mainWindow
  }

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(
      search
        ? `${process.env['ELECTRON_RENDERER_URL']}?${search}`
        : process.env['ELECTRON_RENDERER_URL']
    )
  } else {
    mainWindow.loadFile(
      join(mainDirname, '../renderer/index.html'),
      search ? { search } : undefined
    )
  }
  return mainWindow
}

// Sprint 14 PR E — chat popout chrome. Spawned by the renderer via
// `window:openChatPopout` IPC; carries the email id through the URL
// search string so renderer/main.tsx can boot the popout shell before
// React.render. Sized smaller than the main window since the popout
// only hosts a single AI chat panel (no inbox / detail / settings).
function createPopoutWindow(emailId: number, sessionId: number | null): void {
  const popout = new BrowserWindow({
    width: 480,
    height: 760,
    minWidth: 360,
    minHeight: 520,
    show: false,
    title: 'MailAgent — AI Chat',
    titleBarStyle: 'hiddenInset',
    // 主题 v2 — popout 与主窗同走「一块玻璃」(PopoutShell 已去不透明底)。
    // backgroundColor 完全交给 surfaceWindowOptions: frosted 路径不能出现
    // 任何不透明锚 (alpha 被丢弃会盖死 vibrancy, 见 createWindow 注释)。
    ...surfaceWindowOptions(),
    webPreferences: {
      preload: join(mainDirname, '../preload/index.mjs'),
      sandbox: false
    }
  })

  popout.on('ready-to-show', () => {
    popout.show()
    applyNativeSurface(popout, getPersistedSurface())
  })

  popout.webContents.on('console-message', (event) => {
    const { level, message, sourceId, lineNumber } = event
    if (level === 'error' || level === 'warning') {
      console.error(`[popout:${level}] ${message}\n  at ${sourceId}:${lineNumber}`)
    }
  })

  popout.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })
  attachExternalLinkGuard(popout.webContents)

  // V2.1 3c-3: popout 窗口同样需 apiPort (它也跑 ChatRuntime → loopback serve-api)。
  // Phase 06a cutover fix: popout 也必须带 aiGatewayPort (与主窗 createWindow:146 一致)，否则
  // popout 的 resolveAiGatewayBaseUrl()=null → aiSdkEnabled=false → backend 降 custom-api →
  // 会话清空 + history 空 (dogfood ①②)。
  const search = `popout=1&email=${emailId}${sessionId === null ? '' : `&session=${sessionId}`}&apiPort=${resolveApiPort()}&aiGatewayPort=${resolveAiGatewayPort()}`
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    popout.loadURL(`${process.env['ELECTRON_RENDERER_URL']}?${search}`)
  } else {
    // Electron's loadFile accepts a `search` option that materialises
    // as `?popout=1&email=N` in window.location.search inside the
    // renderer — same shape the dev loadURL path produces, so the
    // bootPopoutModeFromQuery parser handles both transparently.
    popout.loadFile(join(mainDirname, '../renderer/index.html'), { search })
  }
}

// task 08-27 P5「拖出成独立窗口」形态 B —— 轻窗。renderer 经 `window:openDetached`
// 拉起, 把一封邮件 / 一份报告钉在自己的窗口里。范式与 createPopoutWindow 逐环相同
// (query 带模式 + 目标 id + 两个端口 → renderer 在 React.render 之前 boot 出壳),
// 差别只有 query 参数与尺寸 (DETACHED_WINDOW: 读正文/长文比 480 宽的 chat popout 要宽)。
//
// 🔴 形态 B 有意不做的事 (判据见 .trellis/tasks/08-27-l4-tab-workspace/research/
// r13-p5-landscape.md §2.4-2.5): 轻窗不挂 router、不渲染标签条、不写任何标签 store。
// 「把标签整个拖出去」是形态 A, 前提是先翻掉 tab-workspace 的所有权模型 (标签集与主窗
// 共用同一个 localStorage 键且有意不挂 storage 监听), 不在本批。
//
// `id` 一律按字符串过 IPC/query: 邮件是 internal_id (数字), 报告是 report id (字符串),
// 收敛成一种载体后 URLSearchParams 负责转义, 解析侧 (detached-mode) 再按 kind 收窄。
function createDetachedWindow(kind: 'email' | 'report', id: string): void {
  const win = new BrowserWindow({
    width: DETACHED_WINDOW.width,
    height: DETACHED_WINDOW.height,
    minWidth: DETACHED_WINDOW.minWidth,
    minHeight: DETACHED_WINDOW.minHeight,
    show: false,
    title: kind === 'email' ? 'MailAgent — Email' : 'MailAgent — Report',
    titleBarStyle: 'hiddenInset',
    // 与主窗 / popout 同走「一块玻璃」: backgroundColor 全交给 surfaceWindowOptions
    // (frosted 路径不能出现任何不透明锚, 见 createWindow 注释)。
    ...surfaceWindowOptions(),
    webPreferences: {
      preload: join(mainDirname, '../preload/index.mjs'),
      sandbox: false
    }
  })

  win.on('ready-to-show', () => {
    win.show()
    applyNativeSurface(win, getPersistedSurface())
  })

  win.webContents.on('console-message', (event) => {
    const { level, message, sourceId, lineNumber } = event
    if (level === 'error' || level === 'warning') {
      console.error(`[detached:${level}] ${message}\n  at ${sourceId}:${lineNumber}`)
    }
  })

  win.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })
  attachExternalLinkGuard(win.webContents)

  // 🔴 aiGatewayPort 必带 —— 漏传会让轻窗的 resolveAiGatewayBaseUrl() 返 null,
  // AI 面整个降级 (popout 就踩过这一次, 见 createPopoutWindow 里的 cutover fix 注释)。
  const search = new URLSearchParams({
    detach: kind,
    id,
    apiPort: String(resolveApiPort()),
    aiGatewayPort: String(resolveAiGatewayPort())
  }).toString()
  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    win.loadURL(`${process.env['ELECTRON_RENDERER_URL']}?${search}`)
  } else {
    win.loadFile(join(mainDirname, '../renderer/index.html'), { search })
  }
}

let cuOverlayDispose: (() => void) | null = null
let embeddedBrowserDispose: (() => Promise<void>) | null = null

app.whenReady().then(async () => {
  electronApp.setAppUserModelId('ink.chenge.mailagent')

  // Sprint 11 user-feedback — dev-mode dock icon. Packaged builds inherit
  // the icon from electron-builder's `directories.buildResources: build`
  // (auto-applies `build/icon.icns` to the .app bundle); dev mode still
  // shows the generic Electron icon unless we set it explicitly here.
  // PNG path is more reliable than .icns for app.dock.setIcon on macOS in
  // dev mode (some macOS versions silently ignore .icns runtime overrides).
  if (process.platform === 'darwin' && app.dock && is.dev) {
    const iconPath = join(mainDirname, '../../build/icons/1024.png')
    try {
      app.dock.setIcon(iconPath)
      console.log('[dock] dev icon set:', iconPath)
    } catch (err) {
      console.warn('[dock] dev icon load failed:', iconPath, err)
    }
  }

  // Sprint 11 user-feedback — macOS app menu name. Electron's binary
  // Info.plist hardcodes CFBundleName="Electron" so the leftmost macOS
  // app menu reads "Electron" in dev. Rebuild the app menu with the
  // product name explicitly to fix it. `app.setName` (done at module
  // load) drives `{appName}` substitution in the role labels — but the
  // menu first item label needs to be set explicitly because macOS hides
  // the literal label of the first menu and renders the app's CFBundleName.
  if (process.platform === 'darwin') {
    const appMenu = Menu.buildFromTemplate([
      {
        label: 'MailAgent',
        submenu: [
          { role: 'about', label: 'About MailAgent' },
          { type: 'separator' },
          { role: 'services' },
          { type: 'separator' },
          { role: 'hide', label: 'Hide MailAgent' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { role: 'quit', label: 'Quit MailAgent' }
        ]
      },
      { role: 'editMenu' },
      { role: 'viewMenu' },
      {
        label: 'AI',
        submenu: [
          {
            label: 'General Agent',
            // No accelerator — ⌘O is owned by the renderer GlobalShortcuts
            // (useShortcut('cmd+o')). A menu accelerator would double-fire with
            // the renderer binding and immediately toggle the dialog shut, so
            // the menu only does click → IPC → renderer navigates to /sessions
            // and starts a new session there (same action as ⌘O, 08-27 P2).
            click(): void {
              void ensureMainWindow().then((win): void => {
                if (!win || win.isDestroyed()) return
                const send = (): void => win.webContents.send('mailagent:open-general-agent')
                if (win.webContents.isLoading()) {
                  win.webContents.once('did-finish-load', send)
                } else {
                  send()
                }
              })
            }
          }
        ]
      },
      { role: 'windowMenu' }
    ])
    Menu.setApplicationMenu(appMenu)
  }

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  // REVIEW-LOG C-07: set nativeTheme BEFORE BrowserWindow creation to avoid
  // first-paint flash; register appearance IPC sinks for renderer broadcasts.
  bootNativeTheme()
  registerAppearanceIpc()
  // REVIEW-LOG C-02: install before-quit hook so in-flight CLI subprocesses
  // get SIGTERM'd instead of orphaned when the user Cmd+Qs mid-call.
  registerCliLifecycle()
  // Sprint 1.2: IPC handlers (read-only — SQLite direct, ~4ms).
  // Write handlers (resync / update-flag) land in Sprint 5 atop cli_runner.
  registerEmailHandlers()
  // 邮件正文 iframe 内链接 → 系统默认浏览器。EmailBodyFrame 在 iframe 内拦截
  // <a> 点击 (导航前 preventDefault) 后调本 IPC —— 这是主路径, 因为 iframe 的
  // 页面 CSP (frame-src 'self') 会在渲染层把外部导航抢先拦成空白页, 主进程的
  // will-frame-navigate 兜底可能根本不触发。scheme 白名单防 file:// / javascript:。
  typedIpcHandle('shell:openExternal', (_evt, url: unknown) => {
    if (typeof url === 'string' && isExternalNavUrl(url)) {
      void shell.openExternal(url)
    }
  })
  registerAttachmentHandlers()
  // P4b — AI 自然语言检索: 自然语言 → DSL (单次 LLM 调用, 不碰 P4a 搜索逻辑)。
  registerNlSearchHandlers()
  registerComposeRewriteHandlers()
  // V2.1 阶段 3c-4 cutover — chat 引擎全部下沉 renderer（ElectronApi.chat = ChatRuntime 经
  // loopback serve-api，3c-3）。main 不再持 chat IPC handler / dispatcher / 本地 backend
  // （custom-api + notion-agent 由 serve-api 接管）。仅保留 ai_chat.db schema bootstrap：
  // chat_db.ts 是 schema owner（CHAT_DB_VERSION），serve-api ChatDb 绝不建表 → 这里显式
  // getChatDb() 触发首次打开 + migrate，保证 renderer / serve-api 首次 HTTP 写前表已就位。
  try {
    getChatDb()
  } catch (err) {
    console.error('[chat] ai_chat.db bootstrap failed — chat 持久化可能不可用', err)
  }
  // V2.1 阶段 3c (3c-1) — 本地 renderer 直连 loopback serve-api 的透明 token + CORS
  // 注入桥。提前铺设 webRequest 拦截器；electron chat 切 ChatRuntime（3c-3）后 renderer
  // 才真正打 8200。dev 仅注 token（CORS 走 serve-api _DEV_CORS）。
  registerChatLocalBridge()
  // AppleScript reply-draft emergency fallback (`email:createDraft`).
  registerDraftHandlers()
  // Sprint 16 — 主进程持久连接 mail-sync 本地 SSE endpoint, 通过 IPC broadcast
  // 把事件转发给 renderer; 替换 EmailList / Sidebar 5s 硬轮询. 失败自动指数退避
  // 重连, renderer 通过 events:status 看连接状态决定是否启用 fallback polling.
  registerNotificationSystemHandlers({
    getAuthMeta: () => {
      const s = readSettings()
      return {
        notificationAuthState: s.notificationAuthState,
        notificationLastTestedAt: s.notificationLastTestedAt
      }
    },
    saveAuthMeta: (meta) => {
      updateSettingsPatch(meta)
    },
    ensureMainWindow
  })
  registerNotificationFanout({
    getChannelPrefs: () => readSettings().notificationChannelPrefs,
    getSuppressWhenFocused: () => readSettings().suppressBannerWhenFocused,
    ensureMainWindow
  })
  startEventsBridge()
  registerAdminHandlers()
  registerCalendarHandlers()
  registerSettingsHandlers()
  // Notion Agent CLI config bridge — Settings page reads/edits the bound
  // Custom Agent + default model in ~/.notionagents/notion_account.json.
  registerNotionAgentHandlers()
  // task 08-20 — Notion OAuth (notionOauth:start/cancel/listDatabases/
  // selectDatabases/removeConnection + notionOauth:status push)。
  registerNotionOauthHandlers()
  // Sprint 8 §2.2 — electron-updater bridge.
  //
  // We pass the real `autoUpdater` lazily (require-after-app-ready) so test
  // harnesses can opt-out by stubbing the module — see
  // `tests/main/updater.test.ts`. The handler registration itself is
  // unconditional; in dev mode the handler will record `state: 'dev-disabled'`
  // and skip the auto-tick (electron-updater can't read app-update.yml until
  // packaged), but the IPC channels still respond so the SettingsPage UI
  // shows the dev sentinel instead of throwing on `updater:status`.
  let updaterStub: import('./handlers/updater').AutoUpdaterLike | undefined
  if (!is.dev) {
    const { autoUpdater } = requireFromMain('electron-updater') as typeof import('electron-updater')
    updaterStub = autoUpdater as unknown as import('./handlers/updater').AutoUpdaterLike
  }
  registerUpdaterHandlers({ updater: updaterStub })
  // Sprint 18 §PR B — env:* read/write + services:* pm2 control. Must be
  // wired before createWindow so SettingsPage's first env:get on mount has
  // a handler to hit. Both registrations are side-effect-only (no state).
  registerEnvHandlers(watchEnvClear)
  registerServicesHandlers()
  registerDavmailManagedHandlers()
  registerTeamsHandlers()
  registerBackendStopHook(() => getDavMailManager().stop())
  registerBackendStopHook(() => getTeamsBridgeManager().stop())
  registerBackendQuitDrain(finishPendingWorkBeforeQuit)
  // 这里就挂上退出钩子：DavMail 可能先于后台启动，此时退出也要把它停掉。
  registerBackendQuitHook()
  // Opt-in gate (Owner Decision D2): only spawn Teams Bridge if user explicitly enabled Teams.
  const teamsBridgeMgr = getTeamsBridgeManager()
  if (teamsBridgeMgr.isEnabled()) {
    void teamsBridgeMgr.startAndWaitReady()
  }
  // 打包 P2/P3 — onboarding 向导 IPC (status / complete)。
  registerOnboardingHandlers()
  // task 08-27 P4a — 快捷反馈 (截图 / 诊断包 / 提交 / 台账 / 表单页降级)。
  registerFeedbackHandlers()
  // task 09-03 P1-L5 — 资料库：打开 / 访达显示（主进程持路径，renderer 只递 id）+ 预览协议。
  registerLibraryHandlers()
  installLibraryPreviewProtocol()

  let embeddedBrowser: EmbeddedBrowserController | null = null
  try {
    embeddedBrowser = await registerEmbeddedBrowser({
      getHostWindow: () => primaryWindow,
      resolveApiPort,
      getLocalToken: getLocalApiToken
    })
    embeddedBrowserDispose = embeddedBrowser.dispose
    configureBackendBridgeHooks({
      extraEnv: () => embeddedBrowser?.getBridgeEnv() ?? {},
      onApiReady: () => {
        void embeddedBrowser?.syncBridgeWithApi()
      }
    })
  } catch (err) {
    console.error('[embedded-browser] 启动失败 (将回退 headless Chromium 模式)', err)
  }

  typedIpcOn('ping', () => console.log('pong'))

  // Sprint 14 PR E — popout opener. Fire-and-forget from the renderer
  // (the new BrowserWindow shows itself via ready-to-show); no return
  // value or envelope. Bad emailId is silently dropped — the renderer
  // already validates Number.isInteger before sending.
  typedIpcOn('window:openChatPopout', (_evt, emailId: number, sessionId?: number) => {
    if (!Number.isInteger(emailId) || emailId < 0) return
    createPopoutWindow(
      emailId,
      sessionId !== undefined && Number.isInteger(sessionId) && sessionId > 0 ? sessionId : null
    )
  })

  // task 08-27 P5 — 轻窗 opener。同 popout: fire-and-forget, 无 envelope; 坏载荷静默丢弃
  // (renderer 侧已窄化过一次, 这里是最后一道)。
  typedIpcOn('window:openDetached', (_evt, kind: unknown, id: unknown) => {
    if (kind !== 'email' && kind !== 'report') return
    if (typeof id !== 'string' || id === '') return
    createDetachedWindow(kind, id)
  })

  // 打包 P1-4/P1-6 — 后端进程托管 + DB 就绪门控。仅打包模式 (app.isPackaged) 接管:
  //   spawn `mailagent serve` + `mailagent serve-api` (V2 远程访问 FastAPI, 默认开,
  //   MAILAGENT_REMOTE_ACCESS_ENABLED=false 可关; 注入三 env, cwd=DATA_ROOT) + 注册
  //   before-quit SIGTERM (覆盖两个进程), 然后等 **serve** 的 DB 就绪 (db_version==
  //   EXPECTED 且关键表齐全) 再开窗, 避免首帧 IPC 撞 "sync_store.db not found"。
  //   serve-api 是软门控 (内部 fire-and-forget 轮询 /api/health, 起不来只 warn 不阻塞
  //   开窗 —— 远程访问是增量能力, 本地 Electron 不依赖它)。dev / 服务器部署:
  //   registerBackendLifecycle 内部 start() 为 no-op (后端走 pm2), 不阻塞、行为零变更。
  // 降级: 后端起不来 (缺 .env / bad config → serve 崩 → waitReady 快速失败) 或大库迁移
  //   超 120s, 仍开窗 (renderer 各 IPC 自带 not-found 兜底, 用户见空态而非黑屏)。
  //   TODO P2/P3: 此处接 onboarding 门控 —— 新用户无配置时走配置向导而非降级空态。
  if (app.isPackaged) {
    // 打包首次运行: 把 bundle 出厂 prompt 模板 seed 到 <userData>/prompts —— 后端 LLM 默认
    // 读它, 首次该目录空会 fallback 空 prompt (分类质量退化)。须在 backend spawn 前; 仅 copy
    // 不存在的 (不覆盖用户在 Settings→AI 编辑过的); dev (src=dest) 自动跳过。non-fatal。
    seedPromptTemplatesIfNeeded()
    // 先检测用户状态决定分流:
    //   configured → 起后端 + 等 DB 就绪 + 开主窗;
    //   new / config-incomplete → 不起后端 (没 .env 起也会崩), 开 onboarding 向导窗,
    //     由 onboarding:complete 写完 .env 后再起后端 + reload 主界面。
    const state = detectUserState()
    if (state === 'configured') {
      const defaultDbExists = describeDbLocation().defaultExists
      if (!(await confirmEmptyDbStart())) {
        app.quit()
        return
      }
      if (
        process.env.MAILAGENT_BACKEND === 'davmail' &&
        (process.env.DAVMAIL_MANAGED === 'true' || process.env.DAVMAIL_MANAGED === '1')
      ) {
        const davReady = await getDavMailManager().startAndWaitReady(20_000)
        if (!davReady) {
          console.error('[startup] 内置 DavMail 未在超时内就绪，继续启动后端做诊断降级。')
        }
      }
      const backendMgr = registerBackendLifecycle()
      const ready = await backendMgr.waitReady()
      if (!ready) {
        console.error(
          `[startup] 后端未在超时内就绪 (state=${backendMgr.getState()}); 降级开窗。` +
            '可能原因: bad config 或大库迁移超时。'
        )
        // E0-WP2 数据安全网: serve 启动早期 quick_check 失败会写 marker 后 fail-fast
        // 退出 (crash-loop 直到断路器) → waitReady 快速 false。这里读 marker 区分
        // 「数据库损坏」和「慢迁移/坏配置」—— 前者不能静默降级空态, 弹恢复指引。
        // (不在 main 进程跑 quick_check: 1.5 GB 库 ~24s 会冻死事件循环, 读结论即可。)
        const integrity = readDbIntegrityFailure()
        if (integrity) {
          const detail = integrity.failed.map((f) => `${f.db}\n  ${f.detail}`).join('\n')
          dialog.showErrorBox(
            '数据库校验失败',
            'MailAgent 检测到本地数据库损坏, 邮件同步后端已停止以保护数据。\n\n' +
              `${detail}\n\n` +
              '恢复方法: 退出 MailAgent 后, 从备份目录恢复最近一份备份\n' +
              `${integrity.backupsDir || '<数据目录>/data/backups/'}\n\n` +
              '详细步骤见 https://mailagent.chenge.ink/101/troubleshooting/（「数据库校验失败」小节）或仓库脚本 scripts/restore-db-backup.sh。'
          )
        }
      }
      createWindow()
      if (defaultDbExists) void explainDbFallback()
    } else {
      console.log(`[startup] 用户状态=${state}, 进入 onboarding 配置向导。`)
      createWindow({ onboarding: true })
    }
  } else {
    // dev / 服务器部署: 后端走 pm2, 不接管; 行为零变更。
    createWindow()
    void embeddedBrowser?.syncBridgeWithApi()
  }

  const rendererUrl =
    is.dev && process.env['ELECTRON_RENDERER_URL']
      ? process.env['ELECTRON_RENDERER_URL']
      : undefined
  const cuOverlay = registerComputerUseOverlay({
    preloadPath: join(mainDirname, '../preload/index.mjs'),
    rendererHtmlPath: join(mainDirname, '../renderer/index.html'),
    rendererUrl
  })
  cuOverlayDispose = cuOverlay.dispose

  // S3 — embedded AI SDK Gateway 无条件启动 (唯一 chat 引擎; cutover flag 已 GA 移除)。
  // Electron main 内嵌一个 loopback Node HTTP server (/health + /api/ai/config +
  // /api/ai/chat UIMessage 流), dev/打包均可启, 与 serve-api / DavMail 解耦。端口经
  // createWindow 的 ?aiGatewayPort= 注入 renderer (resolveAiGatewayPort 单源)。重依赖
  // ai / @ai-sdk/anthropic 仍经动态 import 进懒 chunk。架构定位见
  // docs/reference/llm-agent/ai-sdk-gateway-architecture.md §13.3 (form A)。
  void (async () => {
    try {
      const { startEmbeddedAiGateway } = await import('./ai_gateway_lifecycle')
      await startEmbeddedAiGateway({ computerUseOverlay: cuOverlay })
    } catch (err) {
      console.error('[ai-gateway] 启动失败 (不影响主流程)', err)
    }
  })()

  registerTray({
    ensureMainWindow,
    getSettings: () => readSettings(),
    onSettingsChanged,
    onSseEvent,
    resolveApiPort,
    resolveAiGatewayPort,
    preloadPath: join(mainDirname, '../preload/index.mjs'),
    rendererHtmlPath: join(mainDirname, '../renderer/index.html'),
    rendererUrl,
    surfaceWindowOptions,
    applyNativeSurface,
    getPersistedSurface
  })
  registerPresence({ resolveApiPort, onSseEvent })
  registerGlobalShortcuts({ ensureMainWindow, resolveApiPort, onSseEvent })

  // F6 — deeplink sink: 聚焦/按需重建主窗口 + 把 target 转给 renderer (useDeeplinkRouter).
  setDeeplinkSink((target) => {
    void ensureMainWindow().then((win): void => {
      if (!win || win.isDestroyed()) return
      const send = (): void => win.webContents.send('mailagent:deeplink', target)
      if (win.webContents.isLoading()) {
        win.webContents.once('did-finish-load', send)
      } else {
        send()
      }
    })
  })
  // Win/Linux 冷启动 argv 里的 deeplink (macOS 走 open-url, 已在 module 级注册).
  const coldUrl = extractDeeplinkFromArgv(process.argv)
  if (coldUrl) dispatchDeeplink(coldUrl)

  app.on('activate', function () {
    void ensureMainWindow()
  })
})

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

// Sprint 3 §2.2 + Sprint 4 §2.1 — abort any in-flight LLM async work on
// quit (translation requests + chat streams) so the CLI subprocess
// teardown (`registerCliLifecycle`) isn't the only path cleaning up.
app.on('before-quit', () => {
  cuOverlayDispose?.()
  void embeddedBrowserDispose?.()
  // DavMail 由后台停止钩子一起停：排队中的邮件要经它发出，这里先停会让它们发不出去。
  // V2.1 阶段 3c-4 cutover：chat dispatcher 的 _inflight 现在在 renderer 进程（ChatRuntime），
  // 随窗口生命周期销毁，main 不再持 → 无 abortAllChatSessions()。notion-agent 子进程串行闸
  // （drainNotionAgentGate）随 main execa backend 一并删除（serve-api asyncio spawn 接管）。
})
