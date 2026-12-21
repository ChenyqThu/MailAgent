// 退出时停后台之前的收尾：关窗、等窗口发出的最后一批写请求和密钥清除，撤回被规则或授权放行的
// 排队邮件，再等人批准的排队邮件按时发出。后台一停，这些信要等到下次启动才会发。

import { BrowserWindow } from 'electron'

import { daemonRead, daemonRequest } from './daemon_api'
import { finishSecretClears } from './secret_clear'

/** 窗口关闭时发出的写请求（补提交的删除、最后一次保存）到达本机后台所需的时间。 */
const WINDOW_REQUESTS_MS = 500
const WINDOW_CLOSE_CAP_MS = 2_000
const POLL_MS = 500
const QUERY_TIMEOUT_MS = 3_000
/** 到点之后留给真正发出的时间。超过就照常退出，没有结果的信由后台下次启动时处理。 */
const SEND_GRACE_MS = 15_000

interface UnfinishedSends {
  items: Array<{ schedule_id: string; status: string; send_at: string; release_basis: string }>
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function openWindows(): BrowserWindow[] {
  return BrowserWindow.getAllWindows().filter((win) => !win.isDestroyed())
}

/**
 * 撤回被规则或授权放行、还在排队的信，失败重试一次。两次都失败返回 false：这时不再等任何信，
 * 被放行的那些由后台下次启动时撤回，人批准的那些下次启动补发。
 */
async function cancelReleasedSends(): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await daemonRequest('POST', '/email/send/cancel-releases', {
        body: { reason: 'app_quit' },
        signal: AbortSignal.timeout(QUERY_TIMEOUT_MS)
      })
      return true
    } catch (err) {
      console.warn('[quit_drain] 撤回按规则排队的邮件失败', err)
    }
  }
  return false
}

/**
 * 等人批准的信，加上已经在发的信（不论来源：被放行的信一旦被认领就撤不回，后台在发到一半时停掉
 * 会让它变成「结果未知」）。还在排队的被放行信不等。查不到就当没有：后台不可达时继续等没有意义，
 * 退出不能卡在这里。
 */
async function readUnfinishedSends(): Promise<UnfinishedSends['items']> {
  try {
    const { items } = await daemonRead<UnfinishedSends>('/email/send', {
      signal: AbortSignal.timeout(QUERY_TIMEOUT_MS)
    })
    return items.filter((item) => item.release_basis === 'human' || item.status === 'sending')
  } catch (err) {
    console.warn('[quit_drain] 查询排队中的邮件失败，直接退出', err)
    return []
  }
}

export async function finishPendingWorkBeforeQuit(): Promise<void> {
  const windows = openWindows()
  if (windows.length > 0) {
    for (const win of windows) win.close()
    const closeDeadline = Date.now() + WINDOW_CLOSE_CAP_MS
    while (openWindows().length > 0 && Date.now() < closeDeadline) await delay(50)
    await delay(WINDOW_REQUESTS_MS)
  }

  await finishSecretClears()

  if (!(await cancelReleasedSends())) return

  let items = await readUnfinishedSends()
  const deadline = Math.max(...items.map((item) => Date.parse(item.send_at))) + SEND_GRACE_MS
  while (items.length > 0 && Date.now() < deadline) {
    await delay(POLL_MS)
    items = await readUnfinishedSends()
  }
}
