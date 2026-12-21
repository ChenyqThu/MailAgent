// 阶段 3 契约 4.7 — 无界面运行的停止登记，按任务号分键。
//
// handleAgentRun 读完 {jobId, claimToken} 就登记（在拉规格之前），结束时注销。POST
// /api/ai/agent-run/stop 凭任务号和领取令牌命中登记，中止原因是 'E_RUN_STOPPED'，运行沿现有路径
// 返回 E_RUN_STOPPED。任务号不在登记里、令牌对不上，一律只回「没停」，不区分原因。
//
// 一个任务号下可以有多条登记：回环上带同一任务号、令牌不对的请求也会先登记，它不能挤掉真正在跑的
// 那一轮。注销只删自己的控制器；停止只中止令牌对得上的那几条。

import { timingSafeEqual } from 'node:crypto'

interface StopEntry {
  claimToken: string
  controller: AbortController
}

const entries = new Map<number, StopEntry[]>()

export function registerAgentRunStop(
  jobId: number,
  claimToken: string,
  controller: AbortController
): void {
  const list = entries.get(jobId)
  if (list) list.push({ claimToken, controller })
  else entries.set(jobId, [{ claimToken, controller }])
}

/** 只删这个控制器的那一条；这个任务号下没有登记了就把键也删掉。 */
export function unregisterAgentRunStop(jobId: number, controller: AbortController): void {
  const list = entries.get(jobId)
  if (!list) return
  const rest = list.filter((entry) => entry.controller !== controller)
  if (rest.length > 0) entries.set(jobId, rest)
  else entries.delete(jobId)
}

/** 登记表里有多少个任务号（测试核对注销后不留空条目）。 */
export function agentRunStopJobCount(): number {
  return entries.size
}

function sameToken(expected: string, given: string): boolean {
  const a = Buffer.from(expected, 'utf8')
  const b = Buffer.from(given, 'utf8')
  return a.length === b.length && timingSafeEqual(a, b)
}

/** 中止这个任务号下令牌对得上的每一条，有一条命中就返回 true；其余什么都不动。 */
export function stopAgentRun(jobId: number, claimToken: string): boolean {
  let stopped = false
  for (const entry of entries.get(jobId) ?? []) {
    if (!sameToken(entry.claimToken, claimToken)) continue
    entry.controller.abort('E_RUN_STOPPED')
    stopped = true
  }
  return stopped
}
