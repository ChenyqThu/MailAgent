// 托盘弹窗入口：补上查询客户端和提示组件，把「需要我」分段交给弹窗。
// 查询客户端的配置同主窗口（electron/renderer/App.tsx）。不挂事件桥：弹窗靠打开时的刷新
// 和牌堆自己的轮询取数。

import * as React from 'react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

import { ErrorBoundary } from '@shared/components/ErrorBoundary'
import { CatchUpNote } from '@shared/components/today/assistant/CatchUpNote'
import { ToastContainer } from '@shared/components/Toast'
import i18n from '@shared/i18n'
import { createMutationCacheWithErrorFallback } from '@shared/lib/mutationErrorFallback'

import { TrayNeedsMe } from './TrayNeedsMe'
import TrayPopoverApp from './TrayPopoverApp'

function focusTrayDeck(): void {
  document
    .querySelector<HTMLElement>('[data-testid="tray-deck"] [data-deck]')
    ?.focus({ preventScroll: true })
}

export default function TrayRoot(): React.ReactElement {
  const [queryClient] = React.useState(
    () =>
      new QueryClient({
        mutationCache: createMutationCacheWithErrorFallback(i18n.t),
        defaultOptions: {
          queries: {
            staleTime: 30_000,
            gcTime: 30 * 60_000,
            refetchOnWindowFocus: false,
            retry: 1
          }
        }
      })
  )
  return (
    <ErrorBoundary label="tray">
      <QueryClientProvider client={queryClient}>
        <TrayPopoverApp
          renderNeedsMe={({ focusRequest, onOpenMain }) => (
            <TrayNeedsMe
              focusRequest={focusRequest}
              onOpenMain={onOpenMain}
              statusSlot={<CatchUpNote onReview={focusTrayDeck} />}
            />
          )}
          onRefresh={() => void queryClient.invalidateQueries()}
        />
        <ToastContainer />
      </QueryClientProvider>
    </ErrorBoundary>
  )
}
