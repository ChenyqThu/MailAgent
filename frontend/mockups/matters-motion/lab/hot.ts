// 页面托管环境的状态保留钩子。发新版时托管环境会重载页面：
//   - 启动前：`window.claude?.hot?.ready ? window.claude.hot.ready(start) : start(window.claude?.hot?.data ?? {})`
//   - 运行中：`window.claude?.hot?.snapshot(() => state)` 注册一个返回纯 JSON 的函数
// 本地开发时 window.claude 不存在，两处都走空分支，照常工作。

export interface ClaudeHot {
  /** 上一版页面 snapshot 留下的数据（可能不存在） */
  data?: unknown
  /** 环境准备好后回调 start(data) */
  ready?: (start: (data: unknown) => void) => void
  /** 注册快照函数；重载前调用，返回值必须是纯 JSON */
  snapshot?: (get: () => unknown) => void
}

declare global {
  interface Window {
    claude?: { hot?: ClaudeHot }
  }
}

/** 按托管环境约定启动。start 只会被调用一次。 */
export function bootWithHot(start: (data: unknown) => void): void {
  let started = false
  const once = (data: unknown): void => {
    if (started) return
    started = true
    start(data ?? {})
  }
  const hot = typeof window !== 'undefined' ? window.claude?.hot : undefined
  if (hot?.ready) hot.ready(once)
  else once(hot?.data ?? {})
}

export function registerHotSnapshot(get: () => unknown): void {
  try {
    window.claude?.hot?.snapshot?.(get)
  } catch {
    // 托管环境的钩子异常不影响页面本身
  }
}
