// 注入到页面里的假桌面环境：只让界面按 macOS 桌面版显示，什么都不真做。
// 同时固定语言和「跟随系统」主题，关掉过渡和动画，藏起悬停提示（出现时机不稳定）。
;(() => {
  const replies = {
    'library:usage': { bytes: 1048576 }
  }
  // 用例给的回应（lib/desktop.ts）：值直接返回，函数按参数算。
  const custom = (window.__uibIpc = window.__uibIpc ?? {})
  const listeners = {}
  // 第一个参数是事件对象，和 Electron 一致。
  window.__uibEmit = (channel, ...args) =>
    (listeners[channel] ?? []).forEach((fn) => fn({}, ...args))
  window.electron = {
    process: { platform: 'darwin', versions: {} },
    ipcRenderer: {
      // 没列出的通道回 null，和网页版 tryInvokeIpc 的结果一致。
      invoke: async (channel, ...args) => {
        const reply = custom[channel]
        return (typeof reply === 'function' ? reply(...args) : reply) ?? replies[channel] ?? null
      },
      send: () => undefined,
      on: (channel, fn) => {
        const all = (listeners[channel] = listeners[channel] ?? [])
        all.push(fn)
        return () => all.splice(all.indexOf(fn), 1)
      },
      removeListener: () => undefined
    }
  }
  // Teams 页在桌面版经 preload 拿连接状态；桥接进程不在隔离环境里，直接说已连接。
  const teamsStatus = {
    enabled: true,
    running: true,
    connected: true,
    hasSession: true,
    authState: 'ok',
    syncPaused: false,
    circuitState: 'CLOSED',
    circuitResetAtMs: null,
    account: {
      accountId: 'acc1',
      email: 'me@example.com',
      displayName: 'Me',
      userMri: '8:orgid:me'
    },
    capabilities: {},
    lastRefreshAtMs: null,
    nextProactiveRefreshAtMs: null,
    scheme: 'skype',
    legacyDirExists: false,
    bridgePort: 47875
  }
  window.api = {
    teams: {
      status: () => Promise.resolve(teamsStatus),
      onStatusChanged: () => () => undefined
    }
  }
  if (!localStorage.getItem('mailagent.language')) {
    localStorage.setItem('mailagent.language', 'zh-CN')
    localStorage.setItem('mailagent.themeMode', 'system')
  }
  const style = document.createElement('style')
  style.textContent =
    '*,*::before,*::after{transition-duration:0s!important;transition-delay:0s!important;' +
    'animation-duration:0s!important;animation-delay:0s!important;caret-color:transparent!important;' +
    'scroll-behavior:auto!important}[role="tooltip"]{display:none!important}'
  document.addEventListener('DOMContentLoaded', () => document.head.append(style))
})()
