import { useEffect } from 'react'

/**
 * 窗口关闭、刷新或跳离页面时同步调用 `flush`，把还没落地的写入立即发出去。
 *
 *   useFlushOnUnload(flushDeferredCommits) // App 根部已经挂了这一条
 *
 * `flush` 要引用稳定（模块级函数或 useCallback），并且必须同步把请求发出去：页面卸载不等
 * 异步准备。HTTP 请求要带 `keepalive: true`，否则会随页面一起被取消。崩溃和强退不会
 * 触发它。
 */
export function useFlushOnUnload(flush: () => void): void {
  useEffect(() => {
    const onUnload = (): void => flush()
    window.addEventListener('pagehide', onUnload)
    window.addEventListener('beforeunload', onUnload)
    return () => {
      window.removeEventListener('pagehide', onUnload)
      window.removeEventListener('beforeunload', onUnload)
    }
  }, [flush])
}
