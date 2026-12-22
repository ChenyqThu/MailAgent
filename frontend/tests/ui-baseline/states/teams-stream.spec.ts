// 消息流的滚动和悬停操作条的位置。没有真实布局就量不出来，所以放在这里，不采控件清单和截图。
import type { Page, Route } from '@playwright/test'

import { NOW_MS } from '../lib/constants'
import { patch } from '../lib/patch'
import { expect, test, type App } from '../lib/test'

const ROOM = '19:room@thread.v2'
const PAGE = 50
const SECOND = 1000

type Json = Record<string, unknown>

const ok = (data: unknown): Json => ({
  status: 'success',
  schema_version: 1,
  data,
  error: null,
  meta: {}
})

const PIXEL =
  '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="180"><rect width="240" height="180"/></svg>'

/** 长短不一，量过的高度和估计值才对不上。 */
const text = (n: number): string =>
  `第 ${n} 条。${'这一句用来把消息撑成几行。'.repeat((n * 7) % 11)}`

const message = (n: number, over: Json = {}): Json => {
  const at = NOW_MS - (1000 - n) * 60 * SECOND
  const mine = n % 6 === 0
  return {
    id: n,
    accountId: 'acc1',
    conversationId: ROOM,
    messageId: at,
    version: at,
    clientMessageId: null,
    threadRootId: null,
    kind: 'user',
    messageType: 'Text',
    senderMri: mine ? '8:orgid:me' : `8:orgid:p${n % 3}`,
    senderName: mine ? 'Me' : ['Ada Lin', 'Ben Ortiz', 'Chloe Park'][n % 3],
    isFromMe: mine,
    sentAtMs: at,
    editedAtMs: null,
    deletedAtMs: null,
    subject: null,
    importance: null,
    contentText: text(n),
    contentHtml: null,
    quotedMessageId: null,
    quotedPreview: null,
    mentionsMe: false,
    hasAttachments: false,
    mentions: [],
    attachments: [],
    reactions: null,
    replies: [],
    replyCount: 0,
    teamsWebUrl: 'https://teams.example.com/l/message/1',
    ...over
  }
}

const image = (id: number): Json => ({
  id,
  ordinal: 0,
  kind: 'image',
  name: 'mockup.png',
  mime: 'image/svg+xml',
  sizeBytes: 1200,
  cacheState: 'cached',
  mediaUrl: `/api/teams/media/${id}`
})

interface Room {
  items: Json[]
  seen: Json[]
  /** 图片什么时候返回由用例决定。 */
  releaseImages: () => void
  add(...rows: Json[]): Promise<void>
}

const ids = (rows: Json[]): number[] => rows.map((row) => row.messageId as number)

/** 接口的响应全由这里给，之后往 items 里加一条就等于收到一条新消息。 */
async function serveRoom(
  app: App,
  options: { first: number; last: number; extra?: Json[]; unread?: number; autoSync?: boolean }
): Promise<Room> {
  const { page } = app
  const items: Json[] = []
  for (let n = options.first; n <= options.last; n++) items.push(message(n))
  items.push(...(options.extra ?? []))
  let release = (): void => undefined
  const images = new Promise<void>((resolve) => (release = resolve))
  const seen: Json[] = []
  let seenId = ids(items)[items.length - 1 - (options.unread ?? 0)]

  await page.route(/\/api\/teams\/status(\?|$)/, async (route: Route) => {
    const response = await route.fetch()
    const body = (await response.json()) as { data: Json }
    Object.assign(body.data, {
      connected: true,
      enabled: true,
      authState: 'OK',
      syncPaused: false,
      circuitState: 'CLOSED',
      autoMarkReadOnView: options.autoSync ?? false
    })
    return route.fulfill({ response, json: body })
  })
  await page.route(
    (url) => decodeURIComponent(url.pathname) === `/api/teams/conversations/${ROOM}`,
    async (route: Route) => {
      const response = await route.fetch()
      const body = (await response.json()) as { data: Json }
      const last = ids(items).at(-1)!
      Object.assign(body.data, {
        chatType: 'group',
        lastMessageId: last,
        localSeenThroughId: seenId,
        serverReadHorizonId: null,
        isUnread: last > seenId,
        unreadMentionCount: 0
      })
      return route.fulfill({ response, json: body })
    }
  )
  await page.route(/\/api\/teams\/conversations\/[^/]+\/outbound/, (route) =>
    route.fulfill({
      json: ok({ conversationId: ROOM, items: [], total: 0, has_more: false, next_cursor: null })
    })
  )
  await page.route(/\/api\/teams\/conversations\/[^/]+\/seen$/, (route) => {
    const body = route.request().postDataJSON() as Json
    seen.push(body)
    seenId = Math.max(seenId, body.messageId as number)
    return route.fulfill({
      json: ok({
        conversationId: ROOM,
        localSeenThroughId: seenId,
        serverReadHorizonId: null,
        syncedToTeams: false
      })
    })
  })
  await page.route(/\/api\/teams\/media\/\d+/, async (route) => {
    await images
    return route.fulfill({ contentType: 'image/svg+xml', body: PIXEL })
  })
  await page.route(/\/api\/teams\/conversations\/[^/]+\/messages/, (route) => {
    const query = new URL(route.request().url()).searchParams
    const before = Number(query.get('before') ?? Infinity)
    const pool = items.filter((row) => (row.messageId as number) < before)
    const rows = pool.slice(-PAGE)
    return route.fulfill({
      json: ok({
        conversationId: ROOM,
        chatType: 'group',
        items: rows,
        total: rows.length,
        has_more: false,
        next_cursor: null,
        hasOlder: pool.length > rows.length,
        hasNewer: false,
        oldestCursor: ids(rows)[0] ?? null,
        newestCursor: ids(rows).at(-1) ?? null,
        fetchedFromBridge: false,
        bridgeStatus: null
      })
    })
  })

  return {
    items,
    seen,
    releaseImages: release,
    async add(...rows) {
      items.push(...rows)
      // 列表每 5 秒读一次本地库。等到最后一条进了响应，再等页面静下来。
      await page.waitForResponse(
        async (response) =>
          /\/messages(\?|$)/.test(response.url()) &&
          (await response.text()).includes(String(rows.at(-1)!.messageId)),
        { timeout: 20_000 }
      )
      await app.settle()
    }
  }
}

async function openRoom(app: App, options: Parameters<typeof serveRoom>[1]): Promise<Room> {
  const { page } = app
  const room = await serveRoom(app, options)
  await app.open('teams')
  await app.click(page.getByTestId('teams-filter-type'))
  await app.click(page.getByRole('menuitemradio', { name: '群聊', exact: true }))
  await page.locator('[data-teams-conv-id]').filter({ hasText: 'Release room' }).click()
  await page.locator('[data-teams-stream-row]').first().waitFor()
  await page.waitForTimeout(1000)
  return room
}

interface Frame {
  /** 被盯住的那一行离列表顶端多远；没画出来是 null。 */
  top: number | null
  bottomGap: number
}

/** 从现在起每一帧记一次位置。 */
async function watch(page: Page, key: string | null): Promise<() => Promise<Frame[]>> {
  await page.evaluate((rowKey) => {
    const scroller = document.querySelector('[data-teams-stream-row]')!.parentElement!
    const frames: { top: number | null; bottomGap: number }[] = []
    const state = window as unknown as { __frames: typeof frames; __stop: boolean }
    state.__frames = frames
    state.__stop = false
    const tick = (): void => {
      if (state.__stop) return
      const box = scroller.getBoundingClientRect()
      const row = rowKey ? scroller.querySelector(`[data-teams-stream-row="${rowKey}"]`) : null
      frames.push({
        top: row ? row.getBoundingClientRect().top - box.top : null,
        bottomGap: scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight
      })
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, key)
  return () =>
    page.evaluate(() => {
      const state = window as unknown as { __frames: Frame[]; __stop: boolean }
      state.__stop = true
      return state.__frames
    }) as Promise<Frame[]>
}

/** 可见区里第二条完整露出来的消息：读的人眼睛停在这附近。 */
const readingRow = (page: Page): Promise<string> =>
  page.evaluate(() => {
    const rows = [...document.querySelectorAll<HTMLElement>('[data-teams-stream-row^="msg:"]')]
    const top = rows[0].parentElement!.getBoundingClientRect().top
    return rows.filter((row) => row.getBoundingClientRect().top >= top)[1].dataset.teamsStreamRow!
  })

const wheel = async (app: App, dy: number): Promise<void> => {
  await app.page.locator('[data-teams-stream-row]').first().locator('..').hover()
  await app.page.mouse.wheel(0, dy)
  await app.settle()
}

const report = (name: string, frames: Frame[]): { drift: number; gap: number } => {
  const tops = frames.map((frame) => frame.top).filter((top) => top !== null)
  const drift = tops.length ? Math.max(...tops.map((top) => Math.abs(top - tops[0]))) : 0
  const gap = Math.max(...frames.map((frame) => frame.bottomGap))
  console.log(
    `[measure] ${name}: 帧数 ${frames.length}, 盯住的行最大位移 ${drift.toFixed(1)}px, 缺行帧 ${frames.length - tops.length}, 结束时离底 ${frames.at(-1)!.bottomGap.toFixed(1)}px, 过程中最大离底 ${gap.toFixed(1)}px`
  )
  return { drift, gap }
}

test('停在底部时跟随新消息', async ({ app }) => {
  const { page } = app
  const room = await openRoom(app, { first: 300, last: 339 })
  let stop = await watch(page, null)
  await room.add(message(341))
  let frames = await stop()
  report('贴底来 1 条', frames)
  expect.soft(frames.at(-1)!.bottomGap).toBeLessThanOrEqual(2)

  stop = await watch(page, null)
  await room.add(...[343, 344, 345, 346, 347].map((n) => message(n)))
  frames = await stop()
  report('贴底连来 5 条', frames)
  expect.soft(frames.at(-1)!.bottomGap).toBeLessThanOrEqual(2)
  await expect(page.locator(`[data-teams-message-id="${message(347).messageId}"]`)).toBeInViewport()
})

test('最后几行变高时保持贴底', async ({ app }) => {
  const { page } = app
  const room = await openRoom(app, {
    first: 300,
    last: 338,
    extra: [message(341, { attachments: [image(900)], hasAttachments: true })]
  })
  await page.getByTestId('teams-img-preview-btn').waitFor({ state: 'attached' })
  let stop = await watch(page, null)
  room.releaseImages()
  await page.waitForFunction(
    () =>
      (document.querySelector('[data-testid="teams-img-preview-btn"] img') as HTMLImageElement)
        ?.naturalHeight > 0
  )
  await page.waitForTimeout(500)
  let frames = await stop()
  report('贴底图片加载', frames)
  expect((await page.getByTestId('teams-img-preview-btn').boundingBox())!.height).toBeGreaterThan(
    100
  )
  expect.soft(frames.at(-1)!.bottomGap).toBeLessThanOrEqual(2)

  stop = await watch(page, null)
  Object.assign(room.items.at(-1)!, { reactions: [{ key: 'like', count: 2 }], version: NOW_MS })
  await page
    .getByTestId('teams-reaction-pill')
    .first()
    .waitFor({ state: 'attached', timeout: 20_000 })
  await app.settle()
  frames = await stop()
  report('贴底加表情', frames)
  expect.soft(frames.at(-1)!.bottomGap).toBeLessThanOrEqual(2)
})

test('上翻时来新消息，画面不动，按钮写出条数', async ({ app }) => {
  const { page } = app
  const room = await openRoom(app, { first: 300, last: 339 })
  await wheel(app, -900)
  const key = await readingRow(page)
  let stop = await watch(page, key)
  await room.add(message(341))
  const one = report('上翻时来 1 条', await stop())
  stop = await watch(page, key)
  // 342 是自己从别处发的，不算。
  await room.add(message(342), message(343))
  const two = report('上翻时又来 2 条', await stop())
  expect.soft(one.drift).toBeLessThanOrEqual(2)
  expect.soft(two.drift).toBeLessThanOrEqual(2)

  const button = page.getByTestId('teams-scroll-to-bottom-btn')
  await expect(button).toContainText('2 条新消息')
  await app.click(button)
  await expect(button).toHaveCount(0)
  await wheel(app, -900)
  await expect(button).not.toContainText('新消息')
})

test('加载更早的消息时画面不动', async ({ app }) => {
  const { page } = app
  await openRoom(app, { first: 200, last: 339 })
  await page.evaluate(() => {
    document.querySelector('[data-teams-stream-row]')!.parentElement!.scrollTop = 0
  })
  await app.settle()
  const key = await readingRow(page)
  const older = page.waitForResponse((response) => response.url().includes('before='))
  const stop = await watch(page, key)
  await page.getByRole('button', { name: '加载更早的历史消息' }).click()
  await older
  await app.settle()
  const { drift } = report('加载更早一页', await stop())
  await expect(page.locator(`[data-teams-stream-row="${key}"]`)).toBeInViewport()
  expect(drift).toBeLessThanOrEqual(2)
})

test('底部露出来才标为已看', async ({ app }) => {
  const { page } = app
  const room = await openRoom(app, { first: 300, last: 339, unread: 30, autoSync: true })
  await expect(page.getByTestId('teams-unread-divider')).toBeInViewport()
  await page.waitForTimeout(1500)
  console.log(`[measure] 只看未读线: ${JSON.stringify(room.seen)}`)
  const before = room.seen.length
  await page.evaluate(() => {
    const scroller = document.querySelector('[data-teams-stream-row]')!.parentElement!
    scroller.scrollTop = scroller.scrollHeight
  })
  await app.settle()
  await page.waitForTimeout(500)
  console.log(`[measure] 滚到底后: ${JSON.stringify(room.seen)}`)
  expect(before).toBe(0)
  expect(room.seen).toEqual([{ messageId: message(339).messageId, syncToTeams: true }])
})

/** 自己发的：短的、长的、连着发的，前面都有别人的话。 */
const MINE = [
  message(341, { isFromMe: false, contentText: '这一条是别人发的。' }),
  message(342, { contentText: '好的' }),
  message(343, { isFromMe: true, senderMri: '8:orgid:me', contentText: '晚上再核对一遍数字。' }),
  message(345, {
    isFromMe: true,
    senderMri: '8:orgid:me',
    contentText: '这一句用来占满整行。'.repeat(20)
  }),
  message(346, {
    isFromMe: true,
    senderMri: '8:orgid:me',
    contentText: '紧跟着的长消息。'.repeat(20)
  })
]

/** 操作条离气泡多远、有没有压到任何一条消息的正文。 */
async function checkToolbars(app: App, where: string): Promise<void> {
  const { page } = app
  for (const row of MINE.slice(1)) {
    const article = page.locator(`[data-teams-message-id="${row.messageId}"]`)
    const copy = article.getByTestId('teams-msg-copy-btn')
    for (const how of ['悬停', '聚焦']) {
      if (how === '悬停') await article.hover({ position: { x: 20, y: 20 } })
      else await copy.focus()
      await page.waitForTimeout(250)
      const seen = await copy.evaluate((button) => {
        const bar = button.parentElement!.getBoundingClientRect()
        const own = button.closest('article')!
        const body = (node: Element): DOMRect =>
          node.querySelector('.text-body.leading-relaxed')!.getBoundingClientRect()
        const bubble = own.querySelector('.text-body.leading-relaxed')!.parentElement!
        const box = bubble.getBoundingClientRect()
        const covered = [...document.querySelectorAll('article[data-teams-message-id]')].filter(
          (node) => {
            const text = body(node)
            return (
              text.left < bar.right &&
              text.right > bar.left &&
              text.top < bar.bottom &&
              text.bottom > bar.top
            )
          }
        )
        return {
          dx: Math.max(0, box.left - bar.right, bar.left - box.right),
          dy: Math.max(0, box.top - bar.bottom, bar.top - box.bottom),
          covered: covered.length,
          opacity: Number(getComputedStyle(button.parentElement!).opacity),
          inside: bar.left >= own.getBoundingClientRect().left
        }
      })
      console.log(
        `[measure] ${where} ${how} ${String(row.contentText).slice(0, 8)}: ${JSON.stringify(seen)}`
      )
      expect.soft(seen.dx, `${where} ${how}：离气泡左右`).toBeLessThanOrEqual(8)
      expect.soft(seen.dy, `${where} ${how}：离气泡上下`).toBeLessThanOrEqual(8)
      expect.soft(seen).toMatchObject({ covered: 0, opacity: 1, inside: true })
    }
    await page.mouse.move(0, 0)
  }
}

test('自己发的消息，操作条贴着气泡', async ({ app }) => {
  await openRoom(app, { first: 330, last: 339, extra: MINE })
  await checkToolbars(app, '会话页')
})

test('今日页侧边里，自己发的消息，操作条贴着气泡', async ({ app }) => {
  const { page } = app
  await serveRoom(app, { first: 330, last: 339, extra: MINE })
  await patch(page, '/api/today', (data) => {
    data.reply = []
    data.teamsAttention = [
      {
        id: 1,
        conversationId: ROOM,
        conversationDisplayName: 'Release room',
        reason: 'mention',
        triggerMessageId: MINE[0].messageId,
        triggerThreadRootId: null,
        triggerSentAtMs: MINE[0].sentAtMs,
        triggerSenderName: 'Ada Lin',
        triggerPreview: 'Could you confirm?'
      }
    ]
  })
  await app.open('today')
  await page
    .getByRole('main')
    .getByTestId('today-section-item')
    .filter({ hasText: 'Release room' })
    .first()
    .click()
  await page.locator('[data-teams-stream-row]').first().waitFor()
  await page.waitForTimeout(1000)
  await checkToolbars(app, '今日页侧边')
})
