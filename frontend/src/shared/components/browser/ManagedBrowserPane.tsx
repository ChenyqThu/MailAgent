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
import { Power } from 'lucide-react'

import type { ManagedBrowserTabInfo } from '@shared/api/types'
import { COMPUTER_USE_IPC } from '@shared/computerUseOverlayContract'
import type {
  EmbeddedBrowserBounds,
  EmbeddedBrowserPreloadApi,
  EmbeddedBrowserState
} from '@shared/embeddedBrowserContract'
import { EmptyState } from '@shared/components/feedback/EmptyState'
import { CopyDetailsButton } from '@shared/components/feedback/QueryErrorState'
import {
  ArrowLeftIcon,
  ArrowRightIcon,
  CircleAlert,
  Code,
  ExternalLinkIcon,
  Globe,
  KeyRoundIcon,
  Loader2,
  Maximize2Icon,
  MoreHorizontal,
  PanelRightIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  RotateCwIcon,
  X
} from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Input } from '@shared/components/ui/input'
import { Popmenu, type PopmenuItem } from '@shared/components/ui/Popmenu'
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

const ICON_BTN = 'w-7 shrink-0 px-0 text-ink-fg-2'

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
    '[role="dialog"], [aria-modal="true"], [data-radix-popper-content-wrapper], [data-popmenu-panel]'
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

  const menuRef = useRef<HTMLButtonElement | null>(null)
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

  const menu: PopmenuItem[] = [
    {
      kind: 'action',
      id: 'cookies',
      label: t('browserPane.manageCookies'),
      icon: <KeyRoundIcon size={14} />,
      onSelect: () => setCookiePanelOpen((prev) => !prev)
    },
    ...(nativeBrowser
      ? [
          {
            kind: 'action' as const,
            id: 'devtools',
            label: t('browserPane.openDevTools'),
            icon: <Code size={14} />,
            onSelect: handleOpenDevTools
          },
          {
            kind: 'action' as const,
            id: 'system',
            label: t('chat.inspector.openInSystemBrowser'),
            icon: <ExternalLinkIcon size={14} />,
            onSelect: handleOpenInSystemBrowser
          },
          { kind: 'separator' as const, id: 'session' },
          {
            kind: 'action' as const,
            id: 'reset',
            label: t('browserPane.resetSession'),
            icon: <RotateCcwIcon size={14} />,
            onSelect: handleResetSession
          }
        ]
      : [
          {
            kind: 'action' as const,
            id: 'chrome',
            label: t('browserPane.openExternalChrome'),
            icon: <ExternalLinkIcon size={14} />,
            onSelect: handleLaunchExternalChrome
          },
          { kind: 'separator' as const, id: 'session' },
          {
            kind: 'action' as const,
            id: 'stop',
            label: t('browserPane.stopKernel'),
            icon: <Power size={14} />,
            tone: 'danger' as const,
            onSelect: handleStopKernel
          }
        ])
  ]

  return (
    <div className="flex h-full min-h-0 flex-col bg-ink-1 text-ink-fg">
      {/* 标题栏：打开的网页（还没有时写名字）和这个面板自己的按钮 */}
      <div className="flex h-11 shrink-0 items-center gap-1 pl-2.5 pr-2.5">
        <div
          role="tablist"
          aria-label={t('browserPane.title')}
          className="scrollbar-none flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto"
        >
          {tabs.length === 0 ? (
            <span className="truncate px-1.5 text-body font-semibold text-ink-fg">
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
                      'flex h-7 max-w-[168px] shrink-0 cursor-pointer items-center gap-1.5 rounded-[var(--r-ctl)] pl-2 pr-1 text-aux transition-colors duration-fast',
                      'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-coral/70',
                      selected
                        ? 'bg-ink-fg/[0.08] text-ink-fg'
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
                        className="grid size-5 shrink-0 place-items-center rounded-[var(--r-tag)] text-ink-fg-2 transition-colors duration-fast hover:bg-ink-fg/[0.08] hover:text-ink-fg"
                      >
                        <X size={12} aria-hidden />
                      </button>
                    </HoverTip>
                  </div>
                </HoverTip>
              )
            })
          )}
          <HoverTip asChild side="bottom" text={t('browserPane.newTab')}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={t('browserPane.newTab')}
              onClick={() => openNewTab('about:blank')}
              className={ICON_BTN}
            >
              <PlusIcon size={16} />
            </Button>
          </HoverTip>
        </div>

        <HoverTip asChild side="bottom" text={t('browserPane.moreMenu')}>
          <Button
            ref={menuRef}
            type="button"
            variant="ghost"
            size="sm"
            aria-label={t('browserPane.moreMenu')}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((prev) => !prev)}
            className={ICON_BTN}
          >
            <MoreHorizontal aria-hidden />
          </Button>
        </HoverTip>
        <Popmenu
          open={menuOpen}
          onClose={() => setMenuOpen(false)}
          ariaLabel={t('browserPane.moreMenu')}
          items={menu}
          triggerRef={menuRef}
          align="end"
          width={260}
          portal
        />
        {mode === 'sidebar' && onPopOutTab && (
          <HoverTip asChild side="bottom" text={t('browserPane.popOutTab')}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={t('browserPane.popOutTab')}
              onClick={onPopOutTab}
              className={ICON_BTN}
            >
              <Maximize2Icon size={16} />
            </Button>
          </HoverTip>
        )}
        {mode === 'tab' && onReturnToSidebar && (
          <HoverTip asChild side="bottom" text={t('browserPane.returnToSidebar')}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={t('browserPane.returnToSidebar')}
              onClick={onReturnToSidebar}
              className={ICON_BTN}
            >
              <PanelRightIcon size={16} />
            </Button>
          </HoverTip>
        )}
        {mode === 'sidebar' && onClose && (
          <HoverTip asChild side="bottom" text={t('browserPane.closeSidebar')}>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              aria-label={t('browserPane.closeSidebar')}
              onClick={onClose}
              className={ICON_BTN}
            >
              <X aria-hidden />
            </Button>
          </HoverTip>
        )}
      </div>

      {/* Agent controlling status banner */}
      {agentActiveOnBrowser && (
        <div
          role="status"
          aria-live="polite"
          className="flex shrink-0 items-center gap-2 px-4 pb-2"
        >
          <span className="size-1.5 shrink-0 animate-pulse rounded-full bg-coral/100 motion-reduce:animate-none" />
          <span className="shrink-0 text-aux text-ink-fg">{t('browserPane.agentControlling')}</span>
          <span className="min-w-0 flex-1 truncate text-aux text-ink-fg-2">
            {activity.actionLabel !== 'starting' && activity.actionLabel}
          </span>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={stoppingAgent}
            onClick={handleStopAgent}
            className="shrink-0"
          >
            {t('browserPane.stopTakeover')}
          </Button>
        </div>
      )}

      <form
        onSubmit={handleNavigateSubmit}
        className="flex shrink-0 items-center gap-1 border-b border-[var(--hairline)] pb-2 pl-2.5 pr-4"
      >
        <HoverTip asChild side="bottom" text={t('browserPane.back')}>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={t('browserPane.back')}
            disabled={Boolean(nativeBrowser && !nativeMeta.canGoBack)}
            onClick={goBack}
            className={ICON_BTN}
          >
            <ArrowLeftIcon size={16} />
          </Button>
        </HoverTip>
        <HoverTip asChild side="bottom" text={t('browserPane.forward')}>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={t('browserPane.forward')}
            disabled={Boolean(nativeBrowser && !nativeMeta.canGoForward)}
            onClick={goForward}
            className={ICON_BTN}
          >
            <ArrowRightIcon size={16} />
          </Button>
        </HoverTip>
        <HoverTip asChild side="bottom" text={t('browserPane.reload')}>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-label={t('browserPane.reload')}
            onClick={reloadPage}
            className={ICON_BTN}
          >
            <RotateCwIcon
              size={16}
              className={cn(nativeMeta.loading && 'animate-spin motion-reduce:animate-none')}
            />
          </Button>
        </HoverTip>
        <Input
          ref={urlInputRef}
          type="text"
          value={urlInput}
          onChange={(e) => setUrlInput(e.target.value)}
          placeholder={t('browserPane.urlPlaceholder')}
          aria-label={t('browserPane.urlPlaceholder')}
          spellCheck={false}
          className="ml-1 h-[30px] min-w-0 flex-1 border-transparent !bg-[var(--surface-card)] px-2.5 placeholder:text-ink-fg-2"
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
          <div className="absolute inset-0 bg-ink-1">
            <EmptyState
              fill
              icon={<Globe size={20} strokeWidth={1.75} />}
              title={t(
                errorCode === 'E_RUNTIME_NOT_INSTALLED'
                  ? 'browserPane.notInstalledTitle'
                  : 'browserPane.modeUnsupportedTitle'
              )}
              hint={t(
                errorCode === 'E_RUNTIME_NOT_INSTALLED'
                  ? 'browserPane.notInstalledHint'
                  : 'browserPane.modeUnsupportedHint'
              )}
              action={
                onOpenConnectors && (
                  <Button type="button" onClick={onOpenConnectors}>
                    {t('browserPane.openConnectors')}
                  </Button>
                )
              }
            />
          </div>
        ) : connStatus === 'disconnected' || connStatus === 'error' ? (
          <div className="absolute inset-0 bg-ink-1/90">
            <EmptyState
              fill
              icon={<CircleAlert size={20} strokeWidth={1.75} className="text-fail" />}
              title={t('browserPane.disconnected')}
              hint={errorFailure?.message}
              action={
                <div className="flex items-center gap-2">
                  <Button type="button" variant="secondary" onClick={handleReconnect}>
                    <RefreshCwIcon size={16} />
                    {t('browserPane.reconnect')}
                  </Button>
                  {errorFailure !== null && <CopyDetailsButton details={errorFailure.details} />}
                </div>
              }
            />
          </div>
        ) : !hasFrame ? (
          <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
            <div className="flex items-center gap-2 text-aux text-ink-fg-2">
              <Loader2 size={14} aria-hidden className="animate-spin motion-reduce:animate-none" />
              <span>{t('browserPane.connecting')}</span>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}
