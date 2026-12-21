// 托盘图标三态：判定、读不到时保持原状、提示文案、事件触发重读、showTrayPopover。

import { beforeEach, afterEach, describe, expect, test, vi } from 'vitest'

const m = vi.hoisted(() => {
  const trays: Array<Record<string, ReturnType<typeof vi.fn>>> = []
  const windows: Array<{
    show: ReturnType<typeof vi.fn>
    focus: ReturnType<typeof vi.fn>
    isVisible: ReturnType<typeof vi.fn>
    webContents: {
      isLoading: ReturnType<typeof vi.fn>
      send: ReturnType<typeof vi.fn>
      once: ReturnType<typeof vi.fn>
    }
  }> = []
  class MockTray {
    setToolTip = vi.fn()
    setTitle = vi.fn()
    setImage = vi.fn()
    destroy = vi.fn()
    isDestroyed = vi.fn(() => false)
    on = vi.fn()
    getBounds = vi.fn(() => ({ x: 900, y: 0, width: 26, height: 22 }))
    popUpContextMenu = vi.fn()
    constructor(public image: unknown) {
      trays.push(this as never)
    }
  }
  class MockBrowserWindow {
    isDestroyed = vi.fn(() => false)
    isVisible = vi.fn(() => false)
    show = vi.fn()
    hide = vi.fn()
    close = vi.fn()
    focus = vi.fn()
    setPosition = vi.fn()
    loadURL = vi.fn(async () => {})
    loadFile = vi.fn(async () => {})
    on = vi.fn()
    webContents = { isLoading: vi.fn(() => false), send: vi.fn(), once: vi.fn() }
    constructor() {
      windows.push(this as never)
    }
  }
  const bitmaps: Array<{ buf: Buffer }> = []
  const createFromBitmap = vi.fn((buf: Buffer) => {
    const img = { buf, setTemplateImage: vi.fn() }
    bitmaps.push(img)
    return img
  })
  return { trays, windows, MockTray, MockBrowserWindow, createFromBitmap, bitmaps }
})

vi.mock('electron', () => ({
  app: { on: vi.fn(), quit: vi.fn(), dock: { setBadge: vi.fn() } },
  BrowserWindow: m.MockBrowserWindow,
  Tray: m.MockTray,
  Menu: { buildFromTemplate: vi.fn() },
  shell: { openExternal: vi.fn() },
  nativeImage: { createFromBitmap: m.createFromBitmap },
  screen: {
    getDisplayNearestPoint: vi.fn(() => ({ workArea: { x: 0, y: 25, width: 1280, height: 775 } }))
  },
  ipcMain: { handle: vi.fn() }
}))

import {
  __testing,
  buildTrayTemplateIcon,
  deriveTrayState,
  registerTray,
  showTrayPopover,
  trayTooltip
} from '../../src/electron/main/tray'

const alpha = (img: { buf: Buffer }): number[] => {
  const out: number[] = []
  for (let i = 3; i < img.buf.length; i += 4) out.push(img.buf[i])
  return out
}

describe('tray ambient state', () => {
  let counts: { needs_me: number; working: number } | null
  let sse: ((p: unknown) => void) | undefined
  let fetchAmbient: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.useFakeTimers()
    m.trays.length = 0
    m.windows.length = 0
    m.bitmaps.length = 0
    __testing.reset()
    counts = { needs_me: 0, working: 0 }
    sse = undefined
    fetchAmbient = vi.fn(async () => counts)
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  const start = async (trayEnabled = true) => {
    const cleanup = registerTray({
      ensureMainWindow: async () => null,
      getSettings: () => ({ trayEnabled, dockBadgeEnabled: false }),
      onSseEvent: (l) => {
        sse = l
        return () => {}
      },
      resolveApiPort: () => 18200,
      resolveAiGatewayPort: () => 18201,
      preloadPath: '/tmp/p.mjs',
      rendererHtmlPath: '/tmp/i.html',
      rendererUrl: 'http://localhost:5173',
      surfaceWindowOptions: () => ({}),
      fetchUnreadTotal: async () => 0,
      fetchAmbient: fetchAmbient as never
    })
    await vi.advanceTimersByTimeAsync(0)
    return cleanup
  }

  test('判定：需要我优先于工作中，其余为平静', () => {
    expect(deriveTrayState({ needs_me: 2, working: 5 })).toBe('needs_me')
    expect(deriveTrayState({ needs_me: 0, working: 1 })).toBe('working')
    expect(deriveTrayState({ needs_me: 0, working: 0 })).toBe('calm')
  })

  test('提示文案按状态写', () => {
    expect(trayTooltip('needs_me', { needs_me: 3, working: 0 })).toBe('3 件事需要我')
    expect(trayTooltip('working', { needs_me: 0, working: 2 })).toBe('助手正在做 2 件事')
    expect(trayTooltip('calm', { needs_me: 0, working: 0 })).toBe('MailAgent')
  })

  test('三种状态的图标像素互不相同，且都是模板图；平静与原图标逐字节一致', () => {
    const calm = buildTrayTemplateIcon() as never as { buf: Buffer; setTemplateImage: never }
    const calm2 = buildTrayTemplateIcon('calm') as never as { buf: Buffer }
    const work = buildTrayTemplateIcon('working') as never as { buf: Buffer }
    const need = buildTrayTemplateIcon('needs_me') as never as { buf: Buffer }
    expect(calm.buf.equals(calm2.buf)).toBe(true)
    expect(calm.buf.equals(work.buf)).toBe(false)
    expect(calm.buf.equals(need.buf)).toBe(false)
    expect(work.buf.equals(need.buf)).toBe(false)
    // 圆点是实心的，圆环中心是空的；平静时同一位置是信封描边
    const idx = (Math.round(9) * 44 + Math.round(36.5)) * 4 + 3
    expect(need.buf[idx]).toBe(255)
    expect(work.buf[idx]).toBe(0)
    expect(calm.buf[idx]).toBeGreaterThan(0)
    expect(calm.buf[idx]).toBeLessThan(255)
    expect(alpha(need).filter((a) => a > 0).length).toBeGreaterThan(0)
  })

  test('启动即读一次：有待办时换成需要我的图标和提示；图标按状态缓存只画一次', async () => {
    counts = { needs_me: 3, working: 1 }
    const cleanup = await start()
    const tray = m.trays[0]
    expect(tray.setToolTip).toHaveBeenLastCalledWith('3 件事需要我')
    expect(tray.setImage).toHaveBeenCalledTimes(1)
    const needImg = tray.setImage.mock.calls[0][0]

    await vi.advanceTimersByTimeAsync(90_000)
    expect(tray.setImage).toHaveBeenCalledTimes(2)
    expect(tray.setImage.mock.calls[1][0]).toBe(needImg)

    counts = { needs_me: 0, working: 2 }
    await vi.advanceTimersByTimeAsync(90_000)
    expect(tray.setToolTip).toHaveBeenLastCalledWith('助手正在做 2 件事')
    counts = { needs_me: 0, working: 0 }
    await vi.advanceTimersByTimeAsync(90_000)
    expect(tray.setToolTip).toHaveBeenLastCalledWith('MailAgent')
    cleanup()
  })

  test('读不到时保持上一次的状态', async () => {
    counts = { needs_me: 1, working: 0 }
    const cleanup = await start()
    const tray = m.trays[0]
    tray.setImage.mockClear()
    tray.setToolTip.mockClear()
    counts = null
    await vi.advanceTimersByTimeAsync(90_000)
    expect(fetchAmbient).toHaveBeenCalledTimes(2)
    expect(tray.setImage).not.toHaveBeenCalled()
    expect(tray.setToolTip).not.toHaveBeenCalled()
    cleanup()
  })

  test('四类事件防抖 300 毫秒后重读；无关事件不读', async () => {
    const cleanup = await start()
    expect(fetchAmbient).toHaveBeenCalledTimes(1)
    sse?.({ event_type: 'email.changed', data: {} })
    await vi.advanceTimersByTimeAsync(400)
    expect(fetchAmbient).toHaveBeenCalledTimes(1)

    for (const t of [
      'assistant.changed',
      'matter.changed',
      'matter.item.dispatch.changed',
      'notification.changed'
    ]) {
      sse?.({ event_type: t, data: {} })
      await vi.advanceTimersByTimeAsync(299)
      sse?.({ event_type: t, data: {} })
      await vi.advanceTimersByTimeAsync(299)
      expect(fetchAmbient).toHaveBeenCalledTimes(1 + [
        'assistant.changed',
        'matter.changed',
        'matter.item.dispatch.changed',
        'notification.changed'
      ].indexOf(t))
      await vi.advanceTimersByTimeAsync(10)
    }
    cleanup()
  })

  test('托盘在设置里关着时不建托盘，也不因读取状态而建', async () => {
    counts = { needs_me: 2, working: 0 }
    const cleanup = await start(false)
    expect(m.trays).toHaveLength(0)
    cleanup()
  })

  describe('showTrayPopover', () => {
    test('托盘没建时返回 false', async () => {
      const cleanup = await start(false)
      expect(showTrayPopover('deck')).toBe(false)
      cleanup()
    })

    test('只显示不切换：连续调用两次都是显示；已加载的窗口带上 focus 载荷', async () => {
      const cleanup = await start()
      expect(showTrayPopover('quick-add')).toBe(true)
      const win = m.windows[0]
      win.isVisible.mockReturnValue(true)
      expect(showTrayPopover('deck')).toBe(true)
      expect(win.show).toHaveBeenCalledTimes(2)
      expect(win.webContents.send.mock.calls).toEqual([
        ['tray:opened', { focus: 'quick-add' }],
        ['tray:opened', { focus: 'deck' }]
      ])
      cleanup()
    })

    test('窗口还在加载时，带焦点目标的打开等加载完成再送；不带参数时不送', async () => {
      const cleanup = await start()
      expect(showTrayPopover('quick-add')).toBe(true)
      const win = m.windows[0]
      // 窗口桩默认已加载完；改成加载中再开一次
      win.webContents.isLoading.mockReturnValue(true)
      win.webContents.send.mockClear()
      showTrayPopover('quick-add')
      expect(win.webContents.send).not.toHaveBeenCalled()
      expect(win.webContents.once).toHaveBeenCalledWith('did-finish-load', expect.any(Function))
      win.webContents.once.mock.calls[0][1]()
      expect(win.webContents.send).toHaveBeenCalledWith('tray:opened', { focus: 'quick-add' })
      win.webContents.once.mockClear()
      showTrayPopover()
      expect(win.webContents.once).not.toHaveBeenCalled()
      cleanup()
    })
  })
})
