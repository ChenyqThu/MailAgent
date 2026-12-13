import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type ClipboardEvent,
  type CompositionEvent,
  type FormEvent,
  type KeyboardEvent,
  type PointerEvent,
  type WheelEvent
} from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowLeft,
  ArrowRight,
  Code2,
  ExternalLink,
  Globe,
  KeyRound,
  Maximize2,
  MoreVertical,
  PanelRight,
  Plus,
  Power,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Square,
  X
} from 'lucide-react'

import type { ManagedBrowserTabInfo } from '@shared/api/types'
import { COMPUTER_USE_IPC } from '@shared/computerUseOverlayContract'
import type {
  EmbeddedBrowserBounds,
  EmbeddedBrowserPreloadApi,
  EmbeddedBrowserState
} from '@shared/embeddedBrowserContract'
import { CopyDetailsButton } from '@shared/components/feedback/QueryErrorState'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { useMailApi } from '@shared/hooks/useMailApi'
import { invokeIpc, openExternalUrl } from '@shared/ipc/client'
import { resolveBrowserLiveWsUrl } from '@shared/lib/apiBaseUrl'
import { caps } from '@shared/lib/caps'
import { cn } from '@shared/lib/cn'
import { offerUndo } from '@shared/lib/deferredCommit'
import { describeError } from '@shared/lib/describeError'
import { toastFailure } from '@shared/lib/toastFailure'
import { useManagedBrowserUi } from '@shared/state/managed-browser-ui'

import { BrowserCookieManagerPanel } from './BrowserCookieManagerPanel'

export interface ManagedBrowserPaneProps {
  mode: 'sidebar' | 'tab'
  onClose?: () => void
  onPopOutTab?: () => void
  onReturnToSidebar?: () => void
  onActiveTitleChange?: (title: string) => void
  onOpenConnectors?: () => void
}

type ConnectionStatus = 'connecting' | 'connected' | 'disconnected' | 'error'

interface DrawGeometry {
  dx: number
  dy: number
  dw: number
  dh: number
  rw: number
  rh: number
}

const CONTROL_KEYS = new Set([
  'Enter',
  'Backspace',
  'Delete',
  'Tab',
  'Escape',
  'ArrowUp',
  'ArrowDown',
  'ArrowLeft',
  'ArrowRight',
  'Home',
  'End',
  'PageUp',
  'PageDown'
])

function modifiersFromEvent(e: {
  altKey: boolean
  ctrlKey: boolean
  metaKey: boolean
  shiftKey: boolean
}): number {
  return (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0)
}

function mouseButtonName(button: number): 'left' | 'middle' | 'right' {
  if (button === 1) return 'middle'
  if (button === 2) return 'right'
  return 'left'
}

function getNativeBrowserApi(): EmbeddedBrowserPreloadApi | null {
  if (typeof window === 'undefined') return null
  const candidate = (window as unknown as { api?: { embeddedBrowser?: EmbeddedBrowserPreloadApi } })
    .api?.embeddedBrowser
  return candidate ?? null
}

function hasOverlappingDomOverlay(viewport: HTMLElement | null): boolean {
  if (!viewport || typeof document === 'undefined') return false
  const box = viewport.getBoundingClientRect()
  if (box.width < 10 || box.height < 10) return false
  const nodes = document.querySelectorAll(
    '[role="dialog"], [aria-modal="true"], [data-radix-popper-content-wrapper]'
  )
  for (const el of nodes) {
    if (viewport.contains(el)) continue
    const r = el.getBoundingClientRect()
    if (r.width <= 0 || r.height <= 0) continue
    const overlaps =
      r.right > box.left && r.left < box.right && r.bottom > box.top && r.top < box.bottom
    if (overlaps) return true
  }
  return false
}

export function ManagedBrowserPane({
  mode,
  onClose,
  onPopOutTab,
  onReturnToSidebar,
  onActiveTitleChange,
  onOpenConnectors
}: ManagedBrowserPaneProps): React.ReactElement {
  const { t } = useTranslation()
  const mailApi = useMailApi()
  const activity = useManagedBrowserUi((s) => s.activity)
  const pendingUrl = useManagedBrowserUi((s) => s.pendingUrl)
  const consumePendingUrl = useManagedBrowserUi((s) => s.consumePendingUrl)
  const nativeBrowser = getNativeBrowserApi()

  const [connStatus, setConnStatus] = useState<ConnectionStatus>(() =>
    nativeBrowser ? 'connected' : 'connecting'
  )
  const [errorCode, setErrorCode] = useState<string | null>(null)
  /** 后台发来的原文，只进「复制详情」（可能是英文异常，也只有中文）。 */
  const [rawDetail, setRawDetail] = useState<string | null>(null)
  const [tabs, setTabs] = useState<ManagedBrowserTabInfo[]>([])
  const [activeTargetId, setActiveTargetId] = useState<string | null>(null)
  const [currentUrl, setCurrentUrl] = useState<string>('about:blank')
  const [urlInput, setUrlInput] = useState<string>('')
  const [hasFrame, setHasFrame] = useState<boolean>(false)
  const [nativeMeta, setNativeMeta] = useState<{
    loading: boolean
    canGoBack: boolean
    canGoForward: boolean
  }>({ loading: false, canGoBack: false, canGoForward: false })
  const [hasCoveringOverlay, setHasCoveringOverlay] = useState<boolean>(false)
  const [reconnectNonce, setReconnectNonce] = useState<number>(0)
  const [stoppingAgent, setStoppingAgent] = useState<boolean>(false)
  const [menuOpen, setMenuOpen] = useState<boolean>(false)
  const [cookiePanelOpen, setCookiePanelOpen] = useState<boolean>(false)

  const menuRef = useRef<HTMLDivElement | null>(null)
  const currentUrlRef = useRef<string>(currentUrl)
  useEffect(() => {
    currentUrlRef.current = currentUrl
  }, [currentUrl])

  const wsRef = useRef<WebSocket | null>(null)
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const viewportBoxRef = useRef<HTMLDivElement | null>(null)
  const urlInputRef = useRef<HTMLInputElement | null>(null)
  const imeInputRef = useRef<HTMLInputElement | null>(null)
  const composingRef = useRef<boolean>(false)
  const lastMoveAtRef = useRef<number>(0)
  const lastImageRef = useRef<HTMLImageElement | null>(null)
  const drawGeomRef = useRef<DrawGeometry>({
    dx: 0,
    dy: 0,
    dw: 1280,
    dh: 900,
    rw: 1280,
    rh: 900
  })
  const remoteSizeRef = useRef<{ rw: number; rh: number }>({ rw: 1280, rh: 900 })
  const onActiveTitleChangeRef = useRef(onActiveTitleChange)
  useEffect(() => {
    onActiveTitleChangeRef.current = onActiveTitleChange
  }, [onActiveTitleChange])
  const tRef = useRef(t)
  useEffect(() => {
    tRef.current = t
  }, [t])

  const applyNativeState = useCallback((state: EmbeddedBrowserState): void => {
    setTabs(state.tabs.map((tab) => ({ id: tab.id, title: tab.title, url: tab.url })))
    setActiveTargetId(state.activeTabId)
    const nextUrl = state.url || 'about:blank'
    setCurrentUrl(nextUrl)
    setNativeMeta({
      loading: Boolean(state.loading),
      canGoBack: Boolean(state.canGoBack),
      canGoForward: Boolean(state.canGoForward)
    })
    if (document.activeElement !== urlInputRef.current) {
      setUrlInput(nextUrl === 'about:blank' ? '' : nextUrl)
    }
    const displayTitle = state.title.trim() || (nextUrl !== 'about:blank' ? nextUrl : '')
    if (displayTitle) {
      onActiveTitleChangeRef.current?.(displayTitle)
    }
  }, [])

  const measureNativeBounds = useCallback(
    (visibleOverride?: boolean): EmbeddedBrowserBounds => {
      const rect = viewportBoxRef.current?.getBoundingClientRect()
      const width = rect ? Math.max(0, Math.round(rect.width)) : 0
      const height = rect ? Math.max(0, Math.round(rect.height)) : 0
      const hidden = cookiePanelOpen || menuOpen || hasCoveringOverlay
      const visible =
        visibleOverride !== undefined
          ? visibleOverride
          : !hidden && width >= 10 && height >= 10 && document.visibilityState !== 'hidden'
      return {
        x: rect ? Math.round(rect.left) : 0,
        y: rect ? Math.round(rect.top) : 0,
        width,
        height,
        visible
      }
    },
    [cookiePanelOpen, menuOpen, hasCoveringOverlay]
  )

  const reportFailure = useCallback(
    (error: unknown): void => {
      toastFailure({ title: t('browserPane.actionFailed'), error, t })
    },
    [t]
  )
  const reportFailureRef = useRef(reportFailure)
  useEffect(() => {
    reportFailureRef.current = reportFailure
  }, [reportFailure])

  const measureNativeBoundsRef = useRef(measureNativeBounds)
  useEffect(() => {
    measureNativeBoundsRef.current = measureNativeBounds
  }, [measureNativeBounds])

  const sendCmd = useCallback((payload: Record<string, unknown>): void => {
    const ws = wsRef.current
    if (!ws || ws.readyState !== WebSocket.OPEN) return
    ws.send(JSON.stringify(payload))
  }, [])

  useEffect(() => {
    if (!menuOpen) return
    const onPointerDown = (e: globalThis.MouseEvent): void => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false)
      }
    }
    const onKeyDown = (e: globalThis.KeyboardEvent): void => {
      if (e.key === 'Escape') setMenuOpen(false)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [menuOpen])

  useEffect(() => {
    if (
      !nativeBrowser ||
      typeof MutationObserver === 'undefined' ||
      typeof document === 'undefined'
    ) {
      return
    }
    let raf = 0
    const checkOverlay = (): void => {
      raf = 0
      setHasCoveringOverlay(hasOverlappingDomOverlay(viewportBoxRef.current))
    }
    const schedule = (): void => {
      if (!raf) raf = window.requestAnimationFrame(checkOverlay)
    }
    schedule()
    const mo = new MutationObserver(schedule)
    mo.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['style', 'class', 'data-state', 'aria-hidden', 'open']
    })
    return () => {
      mo.disconnect()
      if (raf) window.cancelAnimationFrame(raf)
    }
  }, [nativeBrowser])

  useEffect(() => {
    if (!nativeBrowser) return
    let disposed = false
    const unsub = nativeBrowser.onStateChanged((s) => {
      if (!disposed) applyNativeState(s)
    })

    const syncBounds = (): void => {
      if (!disposed) {
        void nativeBrowser.setBounds(measureNativeBoundsRef.current())
      }
    }

    void nativeBrowser
      .attach(measureNativeBoundsRef.current())
      .then((s) => {
        if (!disposed) {
          setConnStatus('connected')
          applyNativeState(s)
        }
      })
      .catch((err) => {
        if (!disposed) reportFailureRef.current(err)
      })

    const box = viewportBoxRef.current
    const ro = box && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(syncBounds) : null
    if (box && ro) ro.observe(box)
    window.addEventListener('resize', syncBounds)
    window.addEventListener('transitionend', syncBounds)
    document.addEventListener('visibilitychange', syncBounds)

    return () => {
      disposed = true
      unsub()
      ro?.disconnect()
      window.removeEventListener('resize', syncBounds)
      window.removeEventListener('transitionend', syncBounds)
      document.removeEventListener('visibilitychange', syncBounds)
      void nativeBrowser.detach()
    }
  }, [nativeBrowser, applyNativeState])

  useEffect(() => {
    if (!nativeBrowser) return
    void nativeBrowser.setBounds(measureNativeBounds())
  }, [nativeBrowser, measureNativeBounds])

  useEffect(() => {
    if (!pendingUrl) return
    if (nativeBrowser) {
      const url = consumePendingUrl()
      if (!url) return
      const cur = currentUrlRef.current
      const op =
        !cur || cur === 'about:blank' ? nativeBrowser.navigate(url) : nativeBrowser.newTab(url)
      void op.then(applyNativeState).catch((err: unknown) => reportFailureRef.current(err))
      return
    }
    if (connStatus !== 'connected') return
    const url = consumePendingUrl()
    if (!url) return
    const cur = currentUrlRef.current
    if (!cur || cur === 'about:blank') {
      sendCmd({ type: 'navigate', url })
    } else {
      sendCmd({ type: 'new_tab', url })
    }
  }, [nativeBrowser, connStatus, pendingUrl, consumePendingUrl, sendCmd, applyNativeState])

  const drawImageToCanvas = useCallback((img: HTMLImageElement, rw: number, rh: number): void => {
    const canvas = canvasRef.current
    if (!canvas) return
    const box = viewportBoxRef.current
    const targetW = Math.max(1, Math.round(box?.clientWidth || canvas.clientWidth || rw))
    const targetH = Math.max(1, Math.round(box?.clientHeight || canvas.clientHeight || rh))
    if (canvas.width !== targetW) canvas.width = targetW
    if (canvas.height !== targetH) canvas.height = targetH
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    ctx.clearRect(0, 0, targetW, targetH)
    const scale = Math.min(targetW / rw, targetH / rh)
    const dw = rw * scale
    const dh = rh * scale
    const dx = (targetW - dw) / 2
    const dy = (targetH - dh) / 2
    ctx.drawImage(img, dx, dy, dw, dh)
    drawGeomRef.current = { dx, dy, dw, dh, rw, rh }
  }, [])

  useEffect(() => {
    const box = viewportBoxRef.current
    if (!box || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(() => {
      if (lastImageRef.current) {
        drawImageToCanvas(lastImageRef.current, remoteSizeRef.current.rw, remoteSizeRef.current.rh)
      }
    })
    ro.observe(box)
    return () => ro.disconnect()
  }, [drawImageToCanvas])

  useEffect(() => {
    if (nativeBrowser) return
    let disposed = false
    const wsUrl = resolveBrowserLiveWsUrl()
    const ws = new WebSocket(wsUrl)
    wsRef.current = ws

    ws.onopen = () => {
      if (disposed) return
      setConnStatus('connected')
      setErrorCode(null)
      setRawDetail(null)
    }

    ws.onmessage = (evt: MessageEvent) => {
      if (disposed || typeof evt.data !== 'string') return
      let msg: Record<string, unknown>
      try {
        msg = JSON.parse(evt.data) as Record<string, unknown>
      } catch {
        return
      }
      const kind = msg.type
      if (kind === 'state') {
        const rawTabs = Array.isArray(msg.tabs) ? (msg.tabs as ManagedBrowserTabInfo[]) : []
        const activeId = typeof msg.activeTargetId === 'string' ? msg.activeTargetId : null
        const url = typeof msg.url === 'string' ? msg.url : 'about:blank'
        const title = typeof msg.title === 'string' ? msg.title : ''
        setTabs(rawTabs)
        setActiveTargetId(activeId)
        setCurrentUrl(url)
        if (document.activeElement !== urlInputRef.current) {
          setUrlInput(url === 'about:blank' ? '' : url)
        }
        const displayTitle = title.trim() || (url !== 'about:blank' ? url : '')
        if (displayTitle) {
          onActiveTitleChangeRef.current?.(displayTitle)
        }
      } else if (kind === 'frame') {
        const b64 = typeof msg.data === 'string' ? msg.data : ''
        if (!b64) return
        const meta =
          (msg.metadata as { deviceWidth?: number; deviceHeight?: number } | undefined) ?? {}
        const img = new Image()
        img.onload = () => {
          if (disposed) return
          const rw = Number(meta.deviceWidth) || img.naturalWidth || 1280
          const rh = Number(meta.deviceHeight) || img.naturalHeight || 900
          remoteSizeRef.current = { rw, rh }
          lastImageRef.current = img
          drawImageToCanvas(img, rw, rh)
          setHasFrame(true)
        }
        img.src = `data:image/jpeg;base64,${b64}`
      } else if (kind === 'error') {
        const code = typeof msg.code === 'string' ? msg.code : null
        setErrorCode(code)
        setRawDetail(typeof msg.message === 'string' ? msg.message : null)
        if (code === 'E_RUNTIME_NOT_INSTALLED' || code === 'E_MODE_NOT_LIVE_VIEWABLE') {
          setConnStatus('error')
        }
      }
    }

    ws.onerror = () => {
      if (disposed) return
      setConnStatus((prev) => (prev === 'error' ? prev : 'error'))
    }

    ws.onclose = () => {
      if (disposed) return
      if (wsRef.current === ws) wsRef.current = null
      setConnStatus((prev) => (prev === 'error' ? prev : 'disconnected'))
    }

    return () => {
      disposed = true
      if (wsRef.current === ws) wsRef.current = null
      ws.close()
    }
  }, [nativeBrowser, reconnectNonce, drawImageToCanvas])

  const clientToRemote = useCallback(
    (clientX: number, clientY: number): { x: number; y: number } => {
      const canvas = canvasRef.current
      const geom = drawGeomRef.current
      if (!canvas) return { x: 0, y: 0 }
      const rect = canvas.getBoundingClientRect()
      if (rect.width <= 0 || rect.height <= 0 || geom.dw <= 0 || geom.dh <= 0) {
        return {
          x: Math.max(0, Math.min(geom.rw, clientX - rect.left)),
          y: Math.max(0, Math.min(geom.rh, clientY - rect.top))
        }
      }
      const scaleX = canvas.width / rect.width
      const scaleY = canvas.height / rect.height
      const canvasX = (clientX - rect.left) * scaleX
      const canvasY = (clientY - rect.top) * scaleY
      const rx = ((canvasX - geom.dx) / geom.dw) * geom.rw
      const ry = ((canvasY - geom.dy) / geom.dh) * geom.rh
      return {
        x: Math.round(Math.max(0, Math.min(geom.rw, rx))),
        y: Math.round(Math.max(0, Math.min(geom.rh, ry)))
      }
    },
    []
  )

  const handlePointerDown = (e: PointerEvent<HTMLCanvasElement>): void => {
    imeInputRef.current?.focus({ preventScroll: true })
    const { x, y } = clientToRemote(e.clientX, e.clientY)
    sendCmd({
      type: 'mouse',
      action: 'mousePressed',
      x,
      y,
      button: mouseButtonName(e.button),
      buttons: e.buttons || 1,
      clickCount: Math.max(1, e.detail || 1),
      modifiers: modifiersFromEvent(e)
    })
  }

  const handlePointerUp = (e: PointerEvent<HTMLCanvasElement>): void => {
    const { x, y } = clientToRemote(e.clientX, e.clientY)
    sendCmd({
      type: 'mouse',
      action: 'mouseReleased',
      x,
      y,
      button: mouseButtonName(e.button),
      buttons: e.buttons,
      clickCount: 1,
      modifiers: modifiersFromEvent(e)
    })
  }

  const handlePointerMove = (e: PointerEvent<HTMLCanvasElement>): void => {
    const now = performance.now()
    if (now - lastMoveAtRef.current < 30) return
    lastMoveAtRef.current = now
    const { x, y } = clientToRemote(e.clientX, e.clientY)
    sendCmd({
      type: 'mouse',
      action: 'mouseMoved',
      x,
      y,
      button: 'none',
      buttons: e.buttons,
      modifiers: modifiersFromEvent(e)
    })
  }

  const handleWheel = (e: WheelEvent<HTMLCanvasElement>): void => {
    e.preventDefault()
    const { x, y } = clientToRemote(e.clientX, e.clientY)
    sendCmd({
      type: 'mouse',
      action: 'wheel',
      x,
      y,
      deltaX: Math.round(e.deltaX),
      deltaY: Math.round(e.deltaY)
    })
  }

  const handleCompositionStart = (): void => {
    composingRef.current = true
  }

  const handleCompositionEnd = (e: CompositionEvent<HTMLInputElement>): void => {
    composingRef.current = false
    const text = e.data || e.currentTarget.value
    e.currentTarget.value = ''
    if (text) sendCmd({ type: 'insert_text', text })
  }

  const handleImeInput = (e: FormEvent<HTMLInputElement>): void => {
    if (composingRef.current) return
    const text = e.currentTarget.value
    if (text) {
      e.currentTarget.value = ''
      sendCmd({ type: 'insert_text', text })
    }
  }

  const handlePaste = (e: ClipboardEvent<HTMLInputElement>): void => {
    const text = e.clipboardData?.getData('text/plain')
    if (text) {
      e.preventDefault()
      sendCmd({ type: 'insert_text', text })
    }
  }

  const handleImeKeyDown = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.nativeEvent.isComposing || composingRef.current || e.key === 'Process') return
    const hasChord = e.ctrlKey || e.metaKey || e.altKey
    if (CONTROL_KEYS.has(e.key) || hasChord) {
      e.preventDefault()
      sendCmd({
        type: 'key',
        action: 'keyDown',
        key: e.key,
        code: e.code,
        ...(e.key === 'Enter' ? { text: '\r' } : {}),
        windowsVirtualKeyCode: e.keyCode || 0,
        modifiers: modifiersFromEvent(e)
      })
    }
  }

  const handleImeKeyUp = (e: KeyboardEvent<HTMLInputElement>): void => {
    if (e.nativeEvent.isComposing || composingRef.current || e.key === 'Process') return
    const hasChord = e.ctrlKey || e.metaKey || e.altKey
    if (CONTROL_KEYS.has(e.key) || hasChord) {
      e.preventDefault()
      sendCmd({
        type: 'key',
        action: 'keyUp',
        key: e.key,
        code: e.code,
        windowsVirtualKeyCode: e.keyCode || 0,
        modifiers: modifiersFromEvent(e)
      })
    }
  }

  const runNative = (action: Promise<EmbeddedBrowserState>): void => {
    void action.then(applyNativeState).catch(reportFailure)
  }

  /** 重新打开刚关掉的标签页（空白页不用），回到原来正看的那一页，收掉占位的空白页。 */
  const reopenTabs = async (
    browser: EmbeddedBrowserPreloadApi,
    urls: readonly string[],
    activeIndex: number,
    afterReset: EmbeddedBrowserState
  ): Promise<void> => {
    let wasActive: string | null = null
    for (const [index, url] of urls.entries()) {
      if (url === '' || url === 'about:blank') continue
      const { activeTabId } = await browser.newTab(url)
      if (index === activeIndex) wasActive = activeTabId
    }
    let state = wasActive === null ? await browser.getState() : await browser.switchTab(wasActive)
    const placeholder = state.tabs.find((tab) => tab.id === afterReset.activeTabId)
    if (placeholder?.url === 'about:blank') state = await browser.closeTab(placeholder.id)
    applyNativeState(state)
  }

  const navigateUrl = (rawUrl: string): void => {
    if (nativeBrowser) {
      runNative(nativeBrowser.navigate(rawUrl))
      return
    }
    sendCmd({ type: 'navigate', url: rawUrl })
  }

  const switchToTab = (tabId: string): void => {
    if (nativeBrowser) {
      runNative(nativeBrowser.switchTab(tabId))
      return
    }
    sendCmd({ type: 'switch_tab', targetId: tabId })
  }

  const openNewTab = (rawUrl = 'about:blank'): void => {
    if (nativeBrowser) {
      runNative(nativeBrowser.newTab(rawUrl))
      return
    }
    sendCmd({ type: 'new_tab', url: rawUrl })
  }

  const closeTargetTab = (tabId: string): void => {
    if (nativeBrowser) {
      runNative(nativeBrowser.closeTab(tabId))
      return
    }
    sendCmd({ type: 'close_tab', targetId: tabId })
  }

  const goBack = (): void => {
    if (nativeBrowser) {
      runNative(nativeBrowser.back())
      return
    }
    sendCmd({ type: 'back' })
  }

  const goForward = (): void => {
    if (nativeBrowser) {
      runNative(nativeBrowser.forward())
      return
    }
    sendCmd({ type: 'forward' })
  }

  const reloadPage = (): void => {
    if (nativeBrowser) {
      runNative(nativeBrowser.reload())
      return
    }
    sendCmd({ type: 'reload' })
  }

  const handleOpenDevTools = (): void => {
    if (!nativeBrowser) return
    void nativeBrowser.openDevTools()
  }

  const handleResetSession = (): void => {
    if (!nativeBrowser) return
    const urls = tabs.map((tab) => tab.url)
    const activeIndex = tabs.findIndex((tab) => tab.id === activeTargetId)
    void nativeBrowser.resetSession().then((state) => {
      applyNativeState(state)
      if (urls.every((url) => url === '' || url === 'about:blank')) return
      offerUndo({
        title: t('browserPane.resetDone', { n: urls.length }),
        undo: () => reopenTabs(nativeBrowser, urls, activeIndex, state),
        onUndoError: reportFailure
      })
    }, reportFailure)
  }

  const handleOpenInSystemBrowser = (): void => {
    const url = currentUrl
    if (!url || !/^https?:\/\//i.test(url)) {
      handleLaunchExternalChrome()
      return
    }
    openExternalUrl(url)
  }

  const handleNavigateSubmit = (e: FormEvent<HTMLFormElement>): void => {
    e.preventDefault()
    const trimmed = urlInput.trim()
    if (!trimmed) return
    navigateUrl(trimmed)
  }

  const handleReconnect = (): void => {
    setConnStatus('connecting')
    setErrorCode(null)
    setRawDetail(null)
    setReconnectNonce((n) => n + 1)
  }

  const handleLaunchExternalChrome = (): void => {
    const fn = mailApi.connector.launchBrowserWindow
    if (!fn) return
    void fn(currentUrl && currentUrl !== 'about:blank' ? { url: currentUrl } : undefined).catch(
      reportFailure
    )
  }

  const handleStopKernel = (): void => {
    const fn = mailApi.connector.stopBrowserLive
    if (!fn) return
    void fn()
      .then(() => {
        setConnStatus('disconnected')
        setHasFrame(false)
      })
      .catch(reportFailure)
  }

  const handleStopAgent = (): void => {
    if (!caps.localServices || stoppingAgent) return
    setStoppingAgent(true)
    void invokeIpc(COMPUTER_USE_IPC.stopActive)
      .catch(reportFailure)
      .finally(() => setStoppingAgent(false))
  }

  const agentActiveOnBrowser = activity.active && activity.surface === 'browser'
  const showSetupCard =
    errorCode === 'E_RUNTIME_NOT_INSTALLED' || errorCode === 'E_MODE_NOT_LIVE_VIEWABLE'
  // 断开卡片：标题固定说「断开了」，原因按错误码归类成人话，原文只进「复制详情」。
  const errorFailure =
    errorCode === null && rawDetail === null
      ? null
      : describeError({ code: errorCode ?? undefined, message: rawDetail ?? '' }, t)

  return (
    <div className="flex h-full min-h-0 flex-col bg-ink-1 text-ink-fg">
      {/* Top tab bar + window controls */}
      <div className="flex items-center gap-1 border-b border-ink-border-soft bg-ink-2 px-2 py-1.5">
        <Globe size={15} strokeWidth={1.75} className="mr-1 shrink-0 text-coral" />
        <div
          role="tablist"
          aria-label={t('browserPane.title')}
          className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto"
        >
          {tabs.length === 0 ? (
            <span className="truncate px-2 py-1 text-aux font-medium text-ink-fg-1">
              {t('browserPane.title')}
            </span>
          ) : (
            tabs.map((tab) => {
              const selected = tab.id === activeTargetId
              const label =
                tab.title.trim() ||
                (tab.url !== 'about:blank' ? tab.url : t('browserPane.untitledTab'))
              return (
                <HoverTip key={tab.id} asChild side="bottom" text={tab.url}>
                  <div
                    role="tab"
                    aria-selected={selected}
                    tabIndex={0}
                    onClick={() => switchToTab(tab.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        switchToTab(tab.id)
                      }
                    }}
                    className={cn(
                      'group flex max-w-[168px] shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2 py-1 text-aux transition-colors duration-fast',
                      selected
                        ? 'bg-ink-4 font-medium text-ink-fg'
                        : 'text-ink-fg-2 hover:bg-ink-3 hover:text-ink-fg'
                    )}
                  >
                    <span className="truncate">{label}</span>
                    <HoverTip asChild side="bottom" text={t('browserPane.closeTab')}>
                      <button
                        type="button"
                        aria-label={t('browserPane.closeTab')}
                        onClick={(e) => {
                          e.stopPropagation()
                          closeTargetTab(tab.id)
                        }}
                        className="grid size-4 shrink-0 place-items-center rounded text-ink-fg-3 hover:bg-ink-5 hover:text-ink-fg"
                      >
                        <X size={11} strokeWidth={2} />
                      </button>
                    </HoverTip>
                  </div>
                </HoverTip>
              )
            })
          )}
          <HoverTip asChild side="bottom" text={t('browserPane.newTab')}>
            <button
              type="button"
              aria-label={t('browserPane.newTab')}
              onClick={() => openNewTab('about:blank')}
              className="grid size-7 shrink-0 place-items-center rounded-md text-ink-fg-2 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg"
            >
              <Plus size={14} strokeWidth={2} />
            </button>
          </HoverTip>
        </div>

        <div className="flex shrink-0 items-center gap-1 pl-1">
          {mode === 'sidebar' && onPopOutTab && (
            <HoverTip asChild side="bottom" text={t('browserPane.popOutTab')}>
              <button
                type="button"
                aria-label={t('browserPane.popOutTab')}
                onClick={onPopOutTab}
                className="grid size-7 place-items-center rounded-md text-ink-fg-2 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg"
              >
                <Maximize2 size={14} strokeWidth={1.75} />
              </button>
            </HoverTip>
          )}
          {mode === 'tab' && onReturnToSidebar && (
            <HoverTip asChild side="bottom" text={t('browserPane.returnToSidebar')}>
              <button
                type="button"
                aria-label={t('browserPane.returnToSidebar')}
                onClick={onReturnToSidebar}
                className="grid size-7 place-items-center rounded-md text-ink-fg-2 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg"
              >
                <PanelRight size={14} strokeWidth={1.75} />
              </button>
            </HoverTip>
          )}
          <div ref={menuRef} className="relative">
            <HoverTip asChild side="bottom" text={t('browserPane.moreMenu')}>
              <button
                type="button"
                aria-label={t('browserPane.moreMenu')}
                aria-expanded={menuOpen}
                onClick={() => setMenuOpen((prev) => !prev)}
                className="grid size-7 place-items-center rounded-md text-ink-fg-2 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg"
              >
                <MoreVertical size={14} strokeWidth={1.75} />
              </button>
            </HoverTip>
            {menuOpen && (
              <div
                role="menu"
                className="absolute right-0 top-8 z-40 min-w-[200px] rounded-lg border border-ink-border bg-ink-2 py-1 shadow-md"
              >
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setMenuOpen(false)
                    setCookiePanelOpen((prev) => !prev)
                  }}
                  className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-aux text-ink-fg transition-colors hover:bg-ink-3"
                >
                  <KeyRound size={14} strokeWidth={1.75} className="shrink-0 text-coral" />
                  <span>{t('browserPane.manageCookies')}</span>
                </button>
                {nativeBrowser ? (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false)
                        handleOpenDevTools()
                      }}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-aux text-ink-fg transition-colors hover:bg-ink-3"
                    >
                      <Code2 size={14} strokeWidth={1.75} className="shrink-0 text-ink-fg-2" />
                      <span>{t('browserPane.openDevTools')}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false)
                        handleOpenInSystemBrowser()
                      }}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-aux text-ink-fg transition-colors hover:bg-ink-3"
                    >
                      <ExternalLink
                        size={14}
                        strokeWidth={1.75}
                        className="shrink-0 text-ink-fg-2"
                      />
                      <span>{t('chat.inspector.openInSystemBrowser')}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false)
                        handleResetSession()
                      }}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-aux text-ink-fg transition-colors hover:bg-ink-3"
                    >
                      <RotateCcw size={14} strokeWidth={1.75} className="shrink-0 text-ink-fg-2" />
                      <span>{t('browserPane.resetSession')}</span>
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false)
                        handleLaunchExternalChrome()
                      }}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-aux text-ink-fg transition-colors hover:bg-ink-3"
                    >
                      <ExternalLink
                        size={14}
                        strokeWidth={1.75}
                        className="shrink-0 text-ink-fg-2"
                      />
                      <span>{t('browserPane.openExternalChrome')}</span>
                    </button>
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        setMenuOpen(false)
                        handleStopKernel()
                      }}
                      className="flex w-full items-center gap-2 px-3 py-1.5 text-left text-aux text-fail transition-colors hover:bg-ink-3"
                    >
                      <Power size={14} strokeWidth={1.75} className="shrink-0" />
                      <span>{t('browserPane.stopKernel')}</span>
                    </button>
                  </>
                )}
              </div>
            )}
          </div>
          {mode === 'sidebar' && onClose && (
            <HoverTip asChild side="bottom" text={t('browserPane.closeSidebar')}>
              <button
                type="button"
                aria-label={t('browserPane.closeSidebar')}
                onClick={onClose}
                className="grid size-7 place-items-center rounded-md text-ink-fg-2 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg"
              >
                <X size={15} strokeWidth={2} />
              </button>
            </HoverTip>
          )}
        </div>
      </div>

      {/* Agent controlling status banner */}
      {agentActiveOnBrowser && (
        <div
          role="status"
          aria-live="polite"
          className="flex items-center justify-between gap-2 border-b border-coral/30 bg-coral/10 px-3 py-1.5"
        >
          <div className="flex min-w-0 items-center gap-2">
            <span className="h-2 w-2 shrink-0 animate-pulse motion-reduce:animate-none rounded-full bg-coral/100" />
            <span className="truncate text-aux font-medium text-ink-fg">
              {t('browserPane.agentControlling')}
            </span>
            {activity.actionLabel && activity.actionLabel !== 'starting' && (
              <span className="truncate text-aux text-ink-fg-2">{activity.actionLabel}</span>
            )}
          </div>
          <button
            type="button"
            disabled={stoppingAgent}
            onClick={handleStopAgent}
            className="inline-flex shrink-0 items-center gap-1 rounded-full bg-coral/100 px-2.5 py-0.5 text-aux font-medium text-accent-fg transition-opacity hover:opacity-90 disabled:opacity-60"
          >
            <Square size={11} fill="currentColor" strokeWidth={2} />
            <span>{t('browserPane.stopTakeover')}</span>
          </button>
        </div>
      )}

      {/* Navigation bar */}
      <form
        onSubmit={handleNavigateSubmit}
        className="flex items-center gap-1 border-b border-ink-border-soft bg-ink-1 px-2 py-1.5"
      >
        <HoverTip asChild side="bottom" text={t('browserPane.back')}>
          <button
            type="button"
            aria-label={t('browserPane.back')}
            disabled={Boolean(nativeBrowser && !nativeMeta.canGoBack)}
            onClick={goBack}
            className="grid size-7 shrink-0 place-items-center rounded-md text-ink-fg-2 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg disabled:opacity-40 disabled:pointer-events-none"
          >
            <ArrowLeft size={14} strokeWidth={1.75} />
          </button>
        </HoverTip>
        <HoverTip asChild side="bottom" text={t('browserPane.forward')}>
          <button
            type="button"
            aria-label={t('browserPane.forward')}
            disabled={Boolean(nativeBrowser && !nativeMeta.canGoForward)}
            onClick={goForward}
            className="grid size-7 shrink-0 place-items-center rounded-md text-ink-fg-2 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg disabled:opacity-40 disabled:pointer-events-none"
          >
            <ArrowRight size={14} strokeWidth={1.75} />
          </button>
        </HoverTip>
        <HoverTip asChild side="bottom" text={t('browserPane.reload')}>
          <button
            type="button"
            aria-label={t('browserPane.reload')}
            onClick={reloadPage}
            className="grid size-7 shrink-0 place-items-center rounded-md text-ink-fg-2 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg"
          >
            <RotateCw
              size={14}
              strokeWidth={1.75}
              className={cn(nativeMeta.loading && 'animate-spin text-coral')}
            />
          </button>
        </HoverTip>
        <input
          ref={urlInputRef}
          type="text"
          value={urlInput}
          onChange={(e) => setUrlInput(e.target.value)}
          placeholder={t('browserPane.urlPlaceholder')}
          aria-label={t('browserPane.urlPlaceholder')}
          spellCheck={false}
          className="h-7 min-w-0 flex-1 rounded-md border border-ink-border-soft bg-ink-2 px-2.5 text-aux text-ink-fg placeholder:text-ink-fg-3 focus:border-coral focus:outline-none"
        />
      </form>

      {/* Native WebContentsView host container (Electron) or live screencast canvas (Web) */}
      <div
        ref={viewportBoxRef}
        data-testid="browser-viewport-box"
        className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-ink-0"
      >
        {!nativeBrowser && (
          <>
            <input
              ref={imeInputRef}
              type="text"
              aria-hidden="true"
              tabIndex={-1}
              onCompositionStart={handleCompositionStart}
              onCompositionEnd={handleCompositionEnd}
              onInput={handleImeInput}
              onPaste={handlePaste}
              onKeyDown={handleImeKeyDown}
              onKeyUp={handleImeKeyUp}
              className="sr-only"
            />
            <canvas
              ref={canvasRef}
              onPointerDown={handlePointerDown}
              onPointerUp={handlePointerUp}
              onPointerMove={handlePointerMove}
              onWheel={handleWheel}
              onContextMenu={(e) => e.preventDefault()}
              className="h-full w-full cursor-default select-none object-contain"
            />
          </>
        )}

        {cookiePanelOpen ? (
          <div className="absolute inset-0 z-20 flex flex-col bg-ink-1">
            <BrowserCookieManagerPanel
              initialTab="stored"
              onClose={() => setCookiePanelOpen(false)}
            />
          </div>
        ) : nativeBrowser ? null : showSetupCard ? (
          <div className="absolute inset-0 flex items-center justify-center bg-ink-0/90 p-6">
            <div className="flex max-w-sm flex-col items-center gap-3 rounded-xl border border-ink-border bg-ink-2 p-5 text-center">
              <Globe size={28} strokeWidth={1.5} className="text-coral" />
              <div className="text-body font-medium text-ink-fg">
                {errorCode === 'E_RUNTIME_NOT_INSTALLED'
                  ? t('browserPane.notInstalledTitle')
                  : t('browserPane.modeUnsupportedTitle')}
              </div>
              <p className="text-aux text-ink-fg-2">
                {errorCode === 'E_RUNTIME_NOT_INSTALLED'
                  ? t('browserPane.notInstalledHint')
                  : t('browserPane.modeUnsupportedHint')}
              </p>
              {onOpenConnectors && (
                <button
                  type="button"
                  onClick={onOpenConnectors}
                  className="rounded-lg bg-coral/100 px-3.5 py-1.5 text-aux font-medium text-accent-fg transition-opacity hover:opacity-90"
                >
                  {t('browserPane.openConnectors')}
                </button>
              )}
            </div>
          </div>
        ) : connStatus === 'disconnected' || connStatus === 'error' ? (
          <div className="absolute inset-0 flex items-center justify-center bg-ink-0/85 p-6">
            <div className="flex max-w-sm flex-col items-center gap-3 rounded-xl border border-ink-border bg-ink-2 p-5 text-center">
              <div className="text-aux font-medium text-ink-fg">
                {t('browserPane.disconnected')}
              </div>
              {errorFailure !== null && (
                <>
                  <p className="text-aux text-ink-fg-2">{errorFailure.message}</p>
                  <CopyDetailsButton details={errorFailure.details} />
                </>
              )}
              <button
                type="button"
                onClick={handleReconnect}
                className="inline-flex items-center gap-1.5 rounded-lg border border-ink-border bg-ink-3 px-3.5 py-1.5 text-aux font-medium text-ink-fg transition-colors hover:bg-ink-4"
              >
                <RefreshCw size={14} strokeWidth={1.75} />
                <span>{t('browserPane.reconnect')}</span>
              </button>
            </div>
          </div>
        ) : !hasFrame ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="flex items-center gap-2 rounded-lg border border-ink-border-soft bg-ink-2/90 px-4 py-2 text-aux text-ink-fg-2">
              <RefreshCw size={14} strokeWidth={1.75} className="animate-spin text-coral" />
              <span>{t('browserPane.connecting')}</span>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}
