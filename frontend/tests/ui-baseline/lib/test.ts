import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { expect, test as base, type Locator, type Page } from '@playwright/test'

import { APP_URL, NOW_MS, WEB_PORT } from './constants'
import { diffControls, type Controls } from './diff'
import { isolateNetwork } from './network'
import { TOKENS } from './tokens'

export { expect }

const here = (path: string): string => fileURLToPath(new URL(path, import.meta.url))

export const WIDE = { width: 1440, height: 900 }
const NARROW = { width: 940, height: 900 }
/** 顶栏和主导航每页都一样，只在 global/shell 里记一次。 */
const SHELL = 'header.h-titlebar, [data-nav-rail]'

export class App {
  /** 打开浮层前调过 overlay()：清单只收新出现的控件。 */
  private onlyNew = false
  private inflight = 0
  private size = WIDE
  /** 引导窗口只在打开时读一次系统深浅，不跟着变，由用例直接改。 */
  private fixedTheme = false

  constructor(
    readonly page: Page,
    readonly module: string
  ) {
    const live = (type: string): boolean => type !== 'eventsource' && type !== 'websocket'
    page.on('request', (r) => live(r.resourceType()) && this.inflight++)
    page.on('requestfinished', (r) => live(r.resourceType()) && this.inflight--)
    page.on('requestfailed', (r) => live(r.resourceType()) && this.inflight--)
  }

  /** 等请求收完、页面不再变化。 */
  async settle(): Promise<void> {
    for (let i = 0; i < 3; i++) {
      await expect.poll(() => this.inflight, { timeout: 30_000 }).toBeLessThanOrEqual(0)
      await this.page.evaluate(() => window.__uib.settle(400, 8000))
      if (this.inflight <= 0) return
    }
  }

  /**
   * 打开应用里的一个地址（例如 'matters'、'settings?tab=ai'）。
   * 应用启动时总是回到上次的标签（首次是「今日」），所以先进首页，再在应用内跳过去。
   */
  async open(path: string): Promise<void> {
    this.onlyNew = false
    await this.page.goto(APP_URL)
    await this.page.getByTestId('today-kicker').waitFor()
    await this.settle()
    await this.page.evaluate((to) => {
      history.pushState({}, '', `/app/${to}`)
      dispatchEvent(new PopStateEvent('popstate'))
    }, path)
    await this.settle()
  }

  /** 打开独立窗口（菜单栏小窗、引导、控制电脑时的浮层），参数同主进程开窗时带的。 */
  async openWindow(query: string, size: { width: number; height: number }): Promise<void> {
    this.onlyNew = false
    this.size = size
    this.fixedTheme = query.startsWith('onboarding')
    await this.page.setViewportSize(size)
    await this.page.goto(`${APP_URL}?${query}&apiPort=${WEB_PORT}`)
    await this.page.locator('#root > *').first().waitFor()
    await this.settle()
  }

  async click(target: Locator): Promise<void> {
    await target.first().click()
    await this.settle()
  }

  /** 打开菜单、弹窗、浮层。之后到 dismiss() 为止，capture() 的清单只记新出现的东西。 */
  async overlay(open: () => Promise<unknown>): Promise<void> {
    await this.page.evaluate(() => window.__uib.mark())
    await open()
    this.onlyNew = true
    await this.settle()
  }

  /** 点开 trigger 带出的浮层并记录。浮层留着，可以接着展开子菜单，最后 dismiss()。 */
  async pop(name: string, trigger: Locator, how: 'click' | 'right' = 'click'): Promise<void> {
    const target = trigger.first()
    // 菜单遇到滚动会自己关掉，先滚到位再点。
    await target.scrollIntoViewIfNeeded()
    await this.settle()
    await this.overlay(() => target.click({ button: how === 'right' ? 'right' : 'left' }))
    await this.capture(name)
  }

  /** 点浮层里的一项，记录随之展开的内容。 */
  async sub(name: string, item: Locator): Promise<void> {
    await item.first().click()
    await this.settle()
    await this.capture(name)
  }

  async dismiss(times = 1): Promise<void> {
    for (let i = 0; i < times; i++) {
      await this.page.keyboard.press('Escape')
      await this.settle()
    }
    this.onlyNew = false
  }

  /** 点开 trigger，再点进其中一项的下一层，只记录最后的样子，然后关掉。 */
  async drill(
    name: string,
    trigger: Locator,
    item: Locator,
    how: 'click' | 'right' = 'click'
  ): Promise<void> {
    const target = trigger.first()
    await target.scrollIntoViewIfNeeded()
    await this.settle()
    await this.overlay(() => target.click({ button: how === 'right' ? 'right' : 'left' }))
    await this.sub(name, item)
    await this.dismiss(2)
  }

  /** pop 加 dismiss。 */
  async menu(name: string, trigger: Locator, how: 'click' | 'right' = 'click'): Promise<void> {
    await this.pop(name, trigger, how)
    await this.dismiss()
  }

  /**
   * 记录当前状态：控件清单，加浅色、深色截图。
   * narrow 再来一遍 940 宽；tall 另拍一张把页面里的滚动区撑开的长图。
   * dragging 用在鼠标还按着的时候，指针留在原处。
   */
  async capture(
    name: string,
    options: { narrow?: boolean; tall?: boolean; shell?: boolean; dragging?: boolean } = {}
  ): Promise<void> {
    // 指针停在按钮上会带出悬停样式，挪到角上。
    if (!options.dragging) await this.page.mouse.move(this.size.width - 1, this.size.height - 1)
    await this.settle()
    await this.inventory(name, options.shell ?? false)
    await this.screenshots(name)
    if (options.tall) {
      const hidden = await this.page.evaluate(() => window.__uib.overflow())
      if (hidden > 0) {
        await this.page.setViewportSize({
          width: this.size.width,
          height: Math.min(this.size.height + hidden, 5000)
        })
        await this.settle()
        await this.screenshots(`${name}-full`)
        await this.page.setViewportSize(this.size)
        await this.settle()
      }
    }
    if (options.narrow) {
      await this.page.setViewportSize(NARROW)
      await this.settle()
      await this.inventory(`${name}@940`, options.shell ?? false)
      await this.screenshots(`${name}@940`)
      await this.page.setViewportSize(this.size)
      await this.settle()
    }
  }

  private async inventory(name: string, shell: boolean): Promise<void> {
    const controls: Controls = await this.page.evaluate((args) => window.__uib.collect(args), {
      tokens: TOKENS,
      onlyNew: this.onlyNew,
      skip: shell || this.onlyNew ? null : SHELL
    })
    expect(Object.keys(controls).length, `${name}：一个控件都没采到，状态没打开`).toBeGreaterThan(0)

    const info = base.info()
    const file = here(`../baseline/${this.module}/${name}.json`)
    const mode = info.config.updateSnapshots
    if (mode === 'all' || mode === 'changed' || !existsSync(file)) {
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, `${JSON.stringify(controls, null, 2)}\n`)
      expect.soft(mode, `${this.module}/${name}：原来没有控件基准，已写入`).not.toBe('missing')
      return
    }
    const changes = diffControls(JSON.parse(readFileSync(file, 'utf8')) as Controls, controls)
    for (const change of changes) {
      info.annotations.push({
        type: 'control-diff',
        description: `${this.module}/${name}  ${change}`
      })
    }
    expect.soft(changes, `控件差异 ${this.module}/${name}`).toEqual([])
  }

  private async screenshots(name: string): Promise<void> {
    for (const scheme of ['light', 'dark'] as const) {
      await this.page.emulateMedia({ colorScheme: scheme, reducedMotion: 'reduce' })
      if (this.fixedTheme) await this.setTheme(scheme)
      await expect(this.page.locator('html')).toHaveAttribute('data-theme', scheme)
      await this.settle()
      await expect.soft(this.page).toHaveScreenshot([this.module, `${name}-${scheme}.png`])
    }
    await this.page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' })
    if (this.fixedTheme) await this.setTheme('light')
  }

  private setTheme(scheme: 'light' | 'dark'): Promise<void> {
    return this.page.evaluate((theme) => {
      document.documentElement.setAttribute('data-theme', theme)
      document.documentElement.classList.toggle('dark', theme === 'dark')
    }, scheme)
  }
}

declare global {
  interface Window {
    __uib: {
      mark(): void
      collect(args: { tokens: [string, string][]; onlyNew: boolean; skip: string | null }): Controls
      settle(quiet: number, limit: number): Promise<void>
      overflow(): number
    }
  }
}

export const test = base.extend<{ app: App }>({
  app: async ({ page }, use, testInfo) => {
    await page.addInitScript({ path: here('./fake-desktop.js') })
    await page.addInitScript({ path: here('./probe.js') })
    await page.clock.setFixedTime(NOW_MS)
    const blocked: string[] = []
    await isolateNetwork(page, blocked)
    const errors: string[] = []
    page.on('pageerror', (error) => errors.push(error.message))
    const module = testInfo.file.replace(/^.*[\\/]/, '').replace(/\.spec\.ts$/, '')
    await use(new App(page, module))
    // 页面还在轮询，收尾时正在转发的请求会报「页面已关闭」。
    await page.unrouteAll({ behavior: 'ignoreErrors' })
    for (const message of new Set(errors)) {
      testInfo.annotations.push({ type: 'pageerror', description: message })
    }
    if (blocked.length) {
      testInfo.annotations.push({
        type: 'blocked-writes',
        description: [...new Set(blocked)].join(', ')
      })
    }
  }
})
