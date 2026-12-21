// 阶段 3 契约 4.5 — 电脑操作的进程级互斥。
//
// 浮层和活动状态在整个进程里只有一份（electron/main/computer_use_overlay.ts），两个
// computer_use_run 同时驱动会互相覆盖。手动聊天、自定义助手、行动项运行共用这一把锁，浏览器表面和
// 桌面表面也共用。拿不到锁时工具抛 E_COMPUTER_USE_BUSY：这次调用的结果是错误，运行本身继续。

import { DomainError } from '../python/domainClient'

let holder: { runId: string } | null = null

/** 拿到锁返回释放函数（只释放这一次持有，重复调用无副作用）；锁被占着返回 null。 */
export function tryAcquireComputerUseLock(runId: string): (() => void) | null {
  if (holder) return null
  const lease = { runId }
  holder = lease
  return () => {
    if (holder === lease) holder = null
  }
}

/** 当前持有者的运行编号（调用编号）；空闲为 null。 */
export function computerUseLockHolder(): string | null {
  return holder?.runId ?? null
}

/** 包住 computer_use_run 的执行体：子循环开始前取锁，正常返回、抛错、被中止都在 finally 里释放。 */
export function withComputerUseLock<I, C extends { toolCallId: string }, R>(
  run: (input: I, ctx: C) => Promise<R>
): (input: I, ctx: C) => Promise<R> {
  return async (input, ctx) => {
    const release = tryAcquireComputerUseLock(ctx.toolCallId)
    if (!release) {
      throw new DomainError(
        'E_COMPUTER_USE_BUSY',
        'Another computer use task is running; try again after it finishes.'
      )
    }
    try {
      return await run(input, ctx)
    } finally {
      release()
    }
  }
}
