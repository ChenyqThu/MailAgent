// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { createContext, runInContext } from 'node:vm'
import { expect, it } from 'vitest'

import { bundle } from '../../scripts/ios-avatar/build.mjs'
import { BOT_AVATAR_SHAPES } from '../../src/shared/bot-avatar/shapes'

const avatar = resolve(__dirname, '../../../ios/MailAgent/Avatar')

// 手机上的形象是打包好提交进仓库的。不一致时重跑 node frontend/scripts/ios-avatar/build.mjs。
it('iPhone 版的形象脚本和桌面的素材、词表、动作表一致', async () => {
  expect(readFileSync(resolve(avatar, 'avatar.js'), 'utf8')).toBe(await bundle())
}, 30_000)

it('停着的形象眨一下眼就停住，首尾是同一帧', () => {
  const context = createContext({})
  runInContext(readFileSync(resolve(avatar, 'avatar.js'), 'utf8'), context)
  const { bloub } = context as unknown as { bloub: Record<string, (...args: unknown[]) => unknown> }
  const look = { style: 'flat', shape: 'circle', color: 'orange' }
  bloub.set(
    1,
    JSON.stringify({
      look,
      state: 'resting',
      size: 24,
      dark: false,
      paper: '#ffffff',
      animated: false,
      calm: false
    })
  )
  const still = bloub.draw(1)
  expect(bloub.busy()).toBe(false)

  bloub.blink(1)
  const frames: unknown[] = []
  for (let now = 0; bloub.busy() && now < 3000; now += 33) {
    bloub.tick(now)
    frames.push(bloub.draw(1))
  }
  expect(bloub.busy()).toBe(false)
  expect(new Set(frames).size).toBeGreaterThan(5)
  expect(frames.at(-1)).toBe(still)
})

it('每种形状都带了毛绒贴图', () => {
  const missing = BOT_AVATAR_SHAPES.filter((id) => !existsSync(resolve(avatar, `shape-${id}.webp`)))
  expect(missing).toEqual([])
})
