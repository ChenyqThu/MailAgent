// 可切换的应用图标。每个 id 对应 build/app-icons/<id>.png（应用和程序坞插件用）和
// assets/app-icons/<id>.webp（设置页缩略图），都由 scripts/app-icons/build.py 生成。

export const APP_ICON_IDS = [
  'classic',
  'graphite',
  'terracotta',
  'ocean',
  'matcha',
  'dusk',
  'mono',
  'blueprint',
  'plush',
  'papercut',
  'pixel',
  'embroidery'
] as const

export type AppIconId = (typeof APP_ICON_IDS)[number]

/** 和安装包自带的图标是同一张。 */
export const DEFAULT_APP_ICON: AppIconId = 'classic'

export function isAppIconId(value: unknown): value is AppIconId {
  return (APP_ICON_IDS as readonly unknown[]).includes(value)
}
