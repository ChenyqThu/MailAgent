import type { Page } from '@playwright/test'

import { APP_URL } from './constants'

const matching =
  (path: string) =>
  (url: URL): boolean =>
    url.origin === new URL(APP_URL).origin && url.pathname === path

/** 造数造不出的状态：照常取后端的响应，改掉其中几处再交给页面。只管读取，在 open() 之前调。 */
export async function patch(
  page: Page,
  path: string,
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- 各接口的响应形状不同
  edit: (data: any, url: URL) => void
): Promise<void> {
  await page.route(matching(path), async (route) => {
    // 同一个地址上的写请求照旧由 network.ts 拦下。
    if (route.request().method() !== 'GET') return route.fallback()
    const response = await route.fetch()
    const body = (await response.json()) as { data: unknown }
    edit(body.data, new URL(route.request().url()))
    await route.fulfill({ response, json: body })
  })
}

/** 让几个接口读取失败。 */
export async function fail(page: Page, ...paths: string[]): Promise<void> {
  for (const path of paths) {
    await page.route(matching(path), (route) =>
      route.fulfill({
        status: 500,
        json: {
          status: 'error',
          schema_version: 1,
          data: null,
          error: { code: 'E_INTERNAL', message: 'sample failure' },
          meta: {}
        }
      })
    )
  }
}
