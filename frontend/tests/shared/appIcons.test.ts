// 图标清单散在几处（TS、生成的文件、文案、插件、打包配置），漏一处就是空白图标或退出后变回默认。

import { readdirSync, readFileSync } from 'node:fs'
import { expect, test } from 'vitest'

import { APP_ICON_IDS, DEFAULT_APP_ICON } from '@shared/lib/appIcons'
import en from '@shared/i18n/locales/en-US/settings.json'
import zh from '@shared/i18n/locales/zh-CN/settings.json'

const ids = [...APP_ICON_IDS].sort()

test('每个图标都有大图、缩略图和中英文名', () => {
  expect(readdirSync('build/app-icons').sort()).toEqual(ids.map((id) => `${id}.png`))
  expect(readdirSync('src/shared/assets/app-icons').sort()).toEqual(ids.map((id) => `${id}.webp`))
  for (const locale of [zh, en]) {
    expect(Object.keys(locale.settings.general.appIcon.names).sort()).toEqual(ids)
  }
})

test('默认图标就是安装包自带的那张', () => {
  expect(readFileSync('scripts/app-icons/build.py', 'utf8')).toContain(
    `DEFAULT = '${DEFAULT_APP_ICON}'`
  )
})

test('程序坞插件的名字和约定值在各处一致', () => {
  const plugin = readFileSync('native/dock-tile/DockTilePlugin.m', 'utf8')
  const main = readFileSync('src/electron/main/app_icon.ts', 'utf8')
  const constant = (name: string): string => new RegExp(`${name} = '([^']+)'`).exec(main)![1]
  expect(plugin).toContain(`kDefaultsKey = @"${constant('APP_ICON_DEFAULTS_KEY')}"`)
  expect(plugin).toContain(`kChangedNotification = @"${constant('APP_ICON_CHANGED_NOTIFICATION')}"`)

  const builder = readFileSync('electron-builder.yml', 'utf8')
  const bundle = /NSDockTilePlugIn: (\S+)/.exec(builder)![1]
  expect(readFileSync('scripts/afterPack.cjs', 'utf8')).toContain(`'${bundle}'`)
  expect(builder).toMatch(/from: build\/app-icons\n\s+to: app-icons/)
})
