// 输入框底部那一行：主按钮的几种状态、「＋」菜单、模型和思考强度弹层，以及窄宽度下不重叠。
import { openSession, say, unfinished, withReplies } from '../lib/chat'
import { APP_URL } from '../lib/constants'
import { LONG_NAME, MANY_VENDORS, ONE_VENDOR, withModels } from '../lib/models'
import { patch } from '../lib/patch'
import { expect, test, type App } from '../lib/test'

const composer = (app: App): ReturnType<App['page']['locator']> =>
  app.page.locator('form:has([data-composer-primary])').last()
const primary = (app: App): ReturnType<App['page']['locator']> =>
  composer(app).locator('[data-composer-primary]')
const model = (app: App): ReturnType<App['page']['locator']> =>
  composer(app).locator('[data-composer-picker="model"]')

const queueOn = (app: App): Promise<void> =>
  patch(app.page, '/api/chat/config', (config: { chatQueuedInputEnabled: boolean }) => {
    config.chatQueuedInputEnabled = true
  })

const type = async (app: App, text: string): Promise<void> => {
  await composer(app).getByRole('textbox').click()
  await app.page.keyboard.type(text)
  await app.settle()
}

/** 上下文占用有数字，工具栏才是最满的样子。 */
const withUsage = (app: App): Promise<void> =>
  patch(
    app.page,
    '/api/chat/sessions/1/messages',
    (rows: Array<{ role: string; context_tokens?: number }>) => {
      for (const row of rows) if (row.role === 'assistant') row.context_tokens = 177_000
    }
  )

const surfaces = {
  page: (app: App) => openSession(app),
  sidebar: (app: App) => openDock(app, 'sidebar'),
  floating: (app: App) => openDock(app, 'floating')
}

async function openDock(app: App, mode: 'floating' | 'sidebar'): Promise<void> {
  await app.page.addInitScript(
    (value) => localStorage.setItem('mailagent.chat.dockMode', value),
    mode
  )
  await app.open('?view=inbox')
  await app.click(app.page.locator('[data-ask-ai]'))
  const dock = app.page.locator('[data-chat-dock]')
  await app.click(dock.getByRole('button', { name: '历史对话' }))
  await app.click(app.page.getByText('Plan the launch week', { exact: true }).last())
}

for (const [surface, open] of Object.entries(surfaces)) {
  test(`${surface}: 平时、有字、回答中、排队中`, async ({ app }) => {
    await queueOn(app)
    await withModels(app.page, MANY_VENDORS)
    await withReplies(app.page, [unfinished(say('正在整理清单'))])
    await open(app)
    await expect(primary(app)).toHaveAttribute('data-composer-primary', 'idle')
    await app.capture(`${surface}-idle`, { narrow: true })
    await type(app, '按清单处理一下')
    await expect(primary(app)).toHaveAttribute('data-composer-primary', 'send')
    await app.capture(`${surface}-typed`, { narrow: true })
    await app.page.keyboard.press('Enter')
    await app.settle()
    await expect(primary(app)).toHaveAttribute('data-composer-primary', 'stop')
    await app.capture(`${surface}-answering`, { narrow: true })
    await type(app, '再补一句')
    await expect(primary(app)).toHaveAttribute('data-composer-primary', 'queue')
    await app.capture(`${surface}-queueing`, { narrow: true })
  })
}

test('发送后按钮变成停止，焦点一直在输入框里；点停止也一样', async ({ app }) => {
  await withReplies(app.page, [unfinished(say('正在整理清单'))])
  await openSession(app)
  await type(app, '按清单处理一下')
  const inInput = (): Promise<boolean> =>
    app.page.evaluate(() => document.activeElement?.getAttribute('contenteditable') === 'true')
  await primary(app).dblclick()
  await app.settle()
  // 双击的第二下不停掉刚开始的回答。
  await expect(primary(app)).toHaveAttribute('data-composer-primary', 'stop')
  expect(await inInput()).toBe(true)
  await primary(app).click()
  await app.settle()
  await expect(primary(app)).toHaveAttribute('data-composer-primary', 'idle')
  expect(await inInput()).toBe(true)
})

test('后台在回答：点停止请求网关停掉这个会话；失败要提示，按钮还是停止', async ({ app }) => {
  const { page } = app
  const origin = new URL(APP_URL).origin
  const at = (pathname: string) => (url: URL) => url.origin === origin && url.pathname === pathname
  let active = true
  let status = 500
  const stopped: unknown[] = []
  await page.route(at('/api/ai/run/active'), (route) =>
    route.fulfill({ json: active ? { active, runId: 'run-1', ageMs: 42_000 } : { active } })
  )
  await page.route(at('/api/ai/run/stop'), (route) => {
    stopped.push(route.request().postDataJSON())
    if (status === 200) active = false
    return route.fulfill({ status, json: { stopped: status === 200 } })
  })
  await openSession(app)
  await expect(primary(app)).toHaveAttribute('data-composer-primary', 'stop')
  await primary(app).click()
  await expect(page.getByText('没能停止回复')).toBeVisible()
  await expect(primary(app)).toHaveAttribute('data-composer-primary', 'stop')
  status = 200
  await primary(app).click()
  await expect(primary(app)).toHaveAttribute('data-composer-primary', 'idle')
  expect(stopped).toEqual([{ sessionId: expect.any(Number) }, { sessionId: expect.any(Number) }])
})

test('add-menu', async ({ app }) => {
  await openSession(app)
  await app.pop('add-menu', composer(app).getByRole('button', { name: '添加', exact: true }))
  await app.sub('add-menu-skills', app.page.getByRole('menuitem', { name: '技能' }))
})

test('model-picker', async ({ app }) => {
  const { page } = app
  await withModels(page, MANY_VENDORS)
  await openSession(app)
  await app.pop('model-picker', model(app))
  const height = async (): Promise<number> => (await page.getByRole('dialog').boundingBox())!.height
  const before = await height()
  for (const [name, vendor] of [
    ['openai', 'OpenAI'],
    ['uncatalogued', '示例办公网关'],
    ['google', 'Google']
  ] as const) {
    await app.sub(`model-picker-${name}`, page.getByRole('tab', { name: vendor }))
    expect(await height(), `${vendor}：切厂商弹层不跳`).toBe(before)
  }
  const search = page.getByRole('textbox', { name: '筛选模型' })
  await search.fill('gpt')
  await app.capture('model-picker-search')
  await search.fill('没有这个模型')
  await app.capture('model-picker-no-match')
  await search.fill('gpt-4o')
  await app.settle()
  await page.getByRole('menuitemradio').first().click()
  await app.capture('model-picker-no-effort')
})

test('model-picker: 键盘选模型、调强度，关闭后接着在原处打字', async ({ app }) => {
  const { page } = app
  await withModels(page, MANY_VENDORS)
  await openSession(app)
  await type(app, '先写一半')
  await model(app).click()
  await app.settle()
  await page.keyboard.press('Shift+Tab')
  const slider = page.getByRole('slider', { name: '思考强度' })
  await slider.focus()
  await expect(slider).toHaveAttribute('aria-valuetext', '中')
  await page.keyboard.press('ArrowRight')
  await expect(slider).toHaveAttribute('aria-valuetext', '高')
  await expect(model(app)).toContainText('高')
  await page.keyboard.press('Escape')
  await app.settle()
  await page.keyboard.type('，再写一半')
  await expect(composer(app).locator('[contenteditable="true"]')).toHaveText('先写一半，再写一半')
})

test('model-picker-one-vendor', async ({ app }) => {
  await withModels(app.page, ONE_VENDOR)
  await openSession(app)
  await app.menu('model-picker-one-vendor', model(app))
})

/** 工具栏里每个可点的控件和它的矩形；弹层里的不算。 */
const rects = (app: App) =>
  composer(app).evaluate((form) => {
    const primaryButton = form.querySelector('[data-composer-primary]')!
    const bar = primaryButton.closest('[class~="group/composer"]')!
    const box = (el: Element): { name: string; l: number; r: number; t: number; b: number } => {
      const r = el.getBoundingClientRect()
      return {
        name: el.getAttribute('aria-label') ?? '',
        l: r.left,
        r: r.right,
        t: r.top,
        b: r.bottom
      }
    }
    return {
      bar: box(bar),
      items: [...bar.querySelectorAll('button')]
        .filter((el) => el.closest('.glass-pop') === null)
        .map(box),
      // 按钮里的文字和图标有没有伸到按钮外面。
      spilling: [...bar.querySelectorAll('button')]
        .filter((el) => el.scrollWidth > el.clientWidth + 1)
        .map((el) => el.getAttribute('aria-label'))
    }
  })

for (const width of [280, 320, 360, 400, 480, 760]) {
  test(`${width}px 宽：控件不重叠、不出界，弹层不被裁`, async ({ app }) => {
    const { page } = app
    await withModels(page, LONG_NAME)
    await withUsage(app)
    await patch(page, '/api/agent/approval-mode', (data: { mode: string }) => {
      data.mode = 'bypass'
    })
    await page.addInitScript(() => localStorage.setItem('mailagent.chat.effort', 'max'))
    await openSession(app)
    await page.addStyleTag({
      content: `form:has([data-composer-primary]) { width: ${width}px !important }`
    })
    await app.settle()

    await expect(model(app)).toContainText('最高')
    await expect(composer(app).getByRole('button', { name: '授权模式' })).toHaveCSS(
      'color',
      await page.evaluate(() => {
        const probe = document.createElement('span')
        probe.className = 'text-fail'
        document.body.append(probe)
        const color = getComputedStyle(probe).color
        probe.remove()
        return color
      })
    )
    const { bar, items, spilling } = await rects(app)
    expect(items.map((i) => i.name)).toHaveLength(5)
    expect(spilling).toEqual([])
    for (const [i, a] of items.entries()) {
      expect(a.l, `${a.name} 左边出界`).toBeGreaterThanOrEqual(bar.l - 0.5)
      expect(a.r, `${a.name} 右边出界`).toBeLessThanOrEqual(bar.r + 0.5)
      for (const b of items.slice(i + 1)) {
        expect(a.r <= b.l + 0.5 || b.r <= a.l + 0.5, `${a.name} 和 ${b.name} 重叠`).toBe(true)
      }
    }
    expect(items.at(-1)!.r - items.at(-1)!.l).toBe(28)
    await app.capture(`toolbar-${width}`)

    const form = (await composer(app).boundingBox())!
    for (const trigger of [
      composer(app).getByRole('button', { name: '添加', exact: true }),
      composer(app).getByRole('button', { name: '授权模式' }),
      model(app)
    ]) {
      await trigger.click()
      await app.settle()
      const pop = (await composer(app).locator('.glass-pop').first().boundingBox())!
      expect(pop.x).toBeGreaterThanOrEqual(form.x - 0.5)
      expect(pop.x + pop.width).toBeLessThanOrEqual(form.x + form.width + 0.5)
      await page.keyboard.press('Escape')
      await app.settle()
    }
  })
}

test('320px 侧栏里的几个弹层', async ({ app }) => {
  const { page } = app
  await withModels(page, MANY_VENDORS)
  await openDock(app, 'sidebar')
  await page.addStyleTag({ content: '[data-chat-dock] { width: 320px !important }' })
  await app.settle()
  await app.menu(
    'narrow-add-menu',
    composer(app).getByRole('button', { name: '添加', exact: true })
  )
  await app.menu('narrow-approval', composer(app).getByRole('button', { name: '授权模式' }))
  await app.pop('narrow-model-picker', model(app))
  await app.sub('narrow-model-picker-openai', page.getByRole('tab', { name: 'OpenAI' }))
})
