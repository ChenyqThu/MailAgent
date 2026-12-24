// @vitest-environment node
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'

import { bundle } from '../../scripts/ios-avatar/build.mjs'
import { BOT_AVATAR_SHAPES } from '../../src/shared/bot-avatar/shapes'

const avatar = resolve(__dirname, '../../../ios/MailAgent/Avatar')

// 手机上的形象是打包好提交进仓库的。不一致时重跑 node frontend/scripts/ios-avatar/build.mjs。
it('iPhone 版的形象脚本和桌面的素材、词表、动作表一致', async () => {
  expect(readFileSync(resolve(avatar, 'avatar.js'), 'utf8')).toBe(await bundle())
}, 30_000)

it('每种形状都带了毛绒贴图', () => {
  const missing = BOT_AVATAR_SHAPES.filter((id) => !existsSync(resolve(avatar, `shape-${id}.webp`)))
  expect(missing).toEqual([])
})
