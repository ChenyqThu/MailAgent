/* eslint-disable mailagent/no-raw-hex --
 * bot 头像的身体色是模块自带的视觉资产（内联进 SVG fill 的主题双值，非全局 token 面），
 * 与 BorderGlow / emailComposerHtml 的既有豁免同类。 */
// bot 头像 —— 色盘。身体色按主题取浅深两个值；眼睛跟背景走，深浅主题自动适配。
// 本文件是跨语言一致性检查的抽取源，BOT_AVATAR_COLORS 保持 `[...] as const` 字面量写法。
// 顺序参与按 id 派生默认外观（random.ts），不能重排。

export const BOT_AVATAR_COLORS = [
  'white',
  'brown',
  'red',
  'orange',
  'yellow',
  'green',
  'teal',
  'blue',
  'purple',
  'pink',
  'gray'
] as const

export type BotColor = (typeof BOT_AVATAR_COLORS)[number]

/** 眼睛的颜色。放在卡片等别的底色上时，由使用处用 --bot-avatar-eye 指定那块底色 */
export const BOT_EYE = 'var(--bot-avatar-eye, var(--background, #fff))'

/** 身体色。white 的浅色值压深过：太接近白底，眼睛会看不见 */
export const COLORS: Record<BotColor, { light: string; dark: string }> = {
  white: { light: '#d6cfbc', dark: '#faf7ee' },
  brown: { light: '#9a6a4f', dark: '#b9855f' },
  red: { light: '#d4574e', dark: '#f07168' },
  orange: { light: '#e36f3d', dark: '#ff8b5e' },
  yellow: { light: '#e5b63c', dark: '#f3cb59' },
  green: { light: '#6da05b', dark: '#86bd72' },
  teal: { light: '#4a9d97', dark: '#63bcb4' },
  blue: { light: '#5583d0', dark: '#6f9ee8' },
  purple: { light: '#8a6cc8', dark: '#a487e0' },
  pink: { light: '#d876a8', dark: '#ef93c1' },
  gray: { light: '#98958c', dark: '#b1aea5' }
}
