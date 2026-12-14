// 后台不可达横幅。挂在 App 根，只在确认连不上 serve-api 时出现。
//
// 判据分两步：
//   1. 查询缓存里出现一次「连不上」（describeError 归为 network）的失败 → 探测一次；
//   2. 探测直接打 serve-api 的无鉴权 /api/health，探测也失败才出横幅。
//      E_NETWORK 也可能来自别的本机服务（MCP 服务没开时就是这个码），不能单凭它下结论。
// 横幅在场时（被关掉也一样）定时再探；探到恢复就收起，并把因为连不上而失败的查询重新拉一遍。
// 主进程开窗不等 serve-api（软门控），冷启动时查询先连不上是正常的。所以在收到就绪广播、探测
// 成功过一次或过了开窗宽限期之前，不出横幅；这一段的恢复由 useApiReadyRefresh 负责。

import { useCallback, useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { CloudOff, RefreshCw, X } from 'lucide-react'

import { resolveApiBaseUrl } from '@shared/components/settings/custom-ai/shared'
import { Button } from '@shared/components/ui/button'
import { onIpcEvent } from '@shared/ipc/client'
import { cn } from '@shared/lib/cn'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { errorKindOf } from '@shared/lib/describeError'
import { API_READY_CHANNEL } from '@shared/lib/ipcChannels'

const PROBE_INTERVAL_MS = 10_000
const PROBE_TIMEOUT_MS = 3_000
/** 由查询失败触发的探测最多这么频繁一次：带轮询的查询连着失败时不跟着连探。 */
const PROBE_THROTTLE_MS = 5_000
/** 开窗后等 serve-api 起来的上限，与主进程软门控的就绪等待上限（30 秒）一致。 */
const STARTUP_GRACE_MS = 30_000

async function probeBackend(): Promise<boolean> {
  try {
    const res = await fetch(`${resolveApiBaseUrl()}/health`, {
      signal: AbortSignal.timeout(PROBE_TIMEOUT_MS)
    })
    return res.ok
  } catch {
    return false
  }
}

export function BackendStatusBanner(): React.ReactElement | null {
  const { t } = useTranslation()
  const queryClient = useQueryClient()
  const [unreachable, setUnreachable] = useState(false)
  const [startupSettled, setStartupSettled] = useState(false)
  // 横幅可能挡住底部的输入框，允许关掉；后台恢复之后再断开时重新出现。
  const [dismissed, setDismissed] = useState(false)
  const unreachableRef = useRef(false)
  const probingRef = useRef(false)
  const lastProbeAtRef = useRef(0)

  const check = useCallback(
    async (force = false): Promise<void> => {
      if (probingRef.current) return
      if (!force && Date.now() - lastProbeAtRef.current < PROBE_THROTTLE_MS) return
      probingRef.current = true
      lastProbeAtRef.current = Date.now()
      const ok = await probeBackend()
      probingRef.current = false
      const wasUnreachable = unreachableRef.current
      unreachableRef.current = !ok
      setUnreachable(!ok)
      if (ok) {
        setStartupSettled(true)
        setDismissed(false)
      }
      // 只在「刚从不可达恢复」时重拉：后台本来就在，失败的查询打的是别的服务，重拉只会再失败。
      if (ok && wasUnreachable) {
        void queryClient.invalidateQueries({
          predicate: (query) =>
            query.state.status === 'error' && errorKindOf(query.state.error) === 'network'
        })
      }
    },
    [queryClient]
  )

  useEffect(
    () =>
      queryClient.getQueryCache().subscribe((event) => {
        if (event.type !== 'updated' || event.action.type !== 'error') return
        if (errorKindOf(event.action.error) === 'network') void check()
      }),
    [queryClient, check]
  )

  useEffect(
    () =>
      onIpcEvent(API_READY_CHANNEL, () => {
        setStartupSettled(true)
        void check(true)
      }),
    [check]
  )

  useEffect(() => {
    const id = window.setTimeout(() => setStartupSettled(true), STARTUP_GRACE_MS)
    return () => window.clearTimeout(id)
  }, [])

  useEffect(() => {
    if (!unreachable) return
    const id = window.setInterval(() => void check(true), PROBE_INTERVAL_MS)
    return () => window.clearInterval(id)
  }, [unreachable, check])

  if (!unreachable || !startupSettled || dismissed) return null
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="backend-status-banner"
      className={cn(
        'fixed bottom-4 left-1/2 z-40 w-[min(460px,calc(100vw-32px))] -translate-x-1/2',
        'flex items-center gap-3 overflow-hidden rounded-md',
        'bg-ink-3/[0.92] backdrop-blur-2xl backdrop-saturate-150',
        'border border-ink-border-soft shadow-[0_8px_24px_rgba(0,0,0,0.35)]',
        'py-2.5 pl-4 pr-2.5'
      )}
    >
      <span aria-hidden className="absolute inset-y-0 left-0 w-1 bg-warn" />
      <CloudOff className="size-4 shrink-0 text-warn" aria-hidden />
      <div className="min-w-0 flex-1">
        <div className="text-aux font-medium text-ink-fg">{t('errors.backendUnreachable')}</div>
        <div className="text-aux text-ink-fg-2">{t('errors.backendUnreachableHint')}</div>
      </div>
      <Button variant="secondary" size="sm" className="shrink-0" onClick={() => void check(true)}>
        <RefreshCw strokeWidth={2} />
        {t('common.recheck')}
      </Button>
      <HoverTip asChild text={t('common.close')}>
        <button
          type="button"
          onClick={() => setDismissed(true)}
          aria-label={t('common.close')}
          className="-ml-1 shrink-0 rounded p-1 text-ink-fg-3 transition-colors duration-fast hover:text-ink-fg-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
        >
          <X className="size-3.5" aria-hidden />
        </button>
      </HoverTip>
    </div>
  )
}
