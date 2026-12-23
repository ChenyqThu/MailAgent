// 桌面版才有的两样东西：主进程通道的回应，和网页版没实现的接口。都在 open() 之前调。
import type { Page } from '@playwright/test'

const HELPERS = `
    const NEVER = () => new Promise(() => undefined)
    const FAIL = () => Promise.reject(new Error('sample failure'))`

/**
 * 给主进程通道和接口编造回应。每一项是要在页面里执行的表达式，求值结果是值或函数；
 * 函数里能用 NEVER（一直不返回）和 FAIL（读取失败）。
 */
export async function desktop(
  page: Page,
  fakes: { ipc?: Record<string, string>; api?: Record<string, Record<string, string>> }
): Promise<void> {
  const record = (entries: Record<string, string>): string =>
    `{${Object.entries(entries)
      .map(([key, value]) => `${JSON.stringify(key)}:(${value})`)
      .join(',')}}`
  const api = Object.fromEntries(
    Object.entries(fakes.api ?? {}).map(([group, methods]) => [group, record(methods)])
  )
  await page.addInitScript(`(() => {
    ${HELPERS}
    Object.assign((window.__uibIpc = window.__uibIpc ?? {}), ${record(fakes.ipc ?? {})})
    Object.assign((window.__uibApi = window.__uibApi ?? {}), ${record(api)})
  })()`)
}

/** 页面开着的时候换掉一个通道的回应。 */
export async function reply(page: Page, channel: string, expression: string): Promise<void> {
  await page.evaluate(`(() => {
    ${HELPERS}
    window.__uibIpc[${JSON.stringify(channel)}] = (${expression})
  })()`)
}

/** 值转成表达式。 */
export const value = (data: unknown): string => JSON.stringify(data)
/** 恒返回这个值的异步接口。 */
export const returns = (data: unknown): string => `async () => (${JSON.stringify(data)})`

/** 模拟主进程发来的消息。 */
export async function emit(page: Page, channel: string, ...args: unknown[]): Promise<void> {
  await page.evaluate(
    ([name, payload]) =>
      (window as unknown as { __uibEmit(channel: string, ...args: unknown[]): void }).__uibEmit(
        name as string,
        ...(payload as unknown[])
      ),
    [channel, args] as const
  )
}
