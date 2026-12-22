import type { Page, Route } from '@playwright/test'

import { APP_URL } from './constants'

/** 这些 POST 只读数据，放行给后端；其余写请求一律在浏览器里拦下，数据库始终不变。 */
const READ_ONLY_POSTS: RegExp[] = [
  /^\/api\/email\/(threads|ai-fields)$/,
  /^\/api\/email\/\d+\/draft-plan$/,
  /^\/api\/contacts\/resolve$/
]

const ok = (data: unknown) => ({
  status: 'success',
  schema_version: 1,
  data,
  error: null,
  meta: {}
})

const folder = (name: string, system: string | null, count: number) => ({
  imap_name: name,
  display_name: name,
  delimiter: '/',
  special_use: system,
  is_system: system !== null,
  has_children: false,
  parent: null,
  message_count: count
})

/** DavMail 不在隔离环境里，文件夹发现给编造的结果。 */
function fakeFolders(): unknown {
  const folders = [
    folder('INBOX', '\\Inbox', 60),
    folder('Sent', '\\Sent', 6),
    folder('Projects', null, 5),
    folder('Receipts', null, 3),
    folder('Archive', null, 0)
  ]
  return {
    folders: folders.map((f) => ({
      ...f,
      is_synced: ['Projects', 'Receipts'].includes(f.imap_name)
    })),
    tree: folders.map((f) => ({ ...f, children: [] })),
    whitelist: ['Projects', 'Receipts']
  }
}

/** 网关在隔离环境里没有，这里给编造的响应。 */
async function fakeGateway(route: Route, pathname: string): Promise<void> {
  if (pathname === '/health') return route.fulfill({ json: { status: 'ok' } })
  if (pathname.startsWith('/api/ai/run/active'))
    return route.fulfill({ json: ok({ active: false, runs: [] }) })
  if (pathname.startsWith('/api/ai/approval/pending'))
    return route.fulfill({ json: ok({ pending: null, items: [] }) })
  return route.fulfill({ json: ok(null) })
}

export async function isolateNetwork(page: Page, blocked: string[]): Promise<void> {
  const origin = new URL(APP_URL).origin
  await page.route('**/*', async (route) => {
    const request = route.request()
    const url = new URL(request.url())
    if (url.protocol === 'data:' || url.protocol === 'blob:') return route.continue()
    if (url.origin !== origin) return route.abort()
    const { pathname } = url
    if (pathname === '/health' || pathname.startsWith('/api/ai/'))
      return fakeGateway(route, pathname)
    if (!pathname.startsWith('/api/')) return route.continue()
    if (request.method() === 'GET' && pathname === '/api/folder/discover')
      return route.fulfill({ json: ok(fakeFolders()) })
    if (request.method() === 'GET' && pathname === '/api/teams/status') {
      // Teams 桥接进程不在隔离环境里，只把连接状态改成已连接。
      const response = await route.fetch()
      const body = (await response.json()) as { data: Record<string, unknown> }
      body.data.connected = true
      return route.fulfill({ response, json: body })
    }
    if (request.method() === 'GET' || READ_ONLY_POSTS.some((re) => re.test(pathname)))
      return route.continue()
    blocked.push(`${request.method()} ${pathname}`)
    return route.fulfill({ json: ok({}) })
  })
}
