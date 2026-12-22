// bot 头像 —— 形状词表与旧形状名的读取映射。
// BOT_AVATAR_SHAPES 和 LEGACY_BOT_SHAPE_MAP 是跨语言一致性检查
// （tests/config/test_bot_avatar_vocab_parity.py）的抽取源，保持字面量写法。

export const BOT_AVATAR_SHAPES = [
  'circle',
  'pebble',
  'squircle',
  'capsule',
  'triangle',
  'hexagon',
  'cloud',
  'droplet',
  'square',
  'diamond',
  'pentagon',
  'ghost',
  'jellyfish',
  'octopus'
] as const

export type BotShape = (typeof BOT_AVATAR_SHAPES)[number]

/**
 * 旧形状名 → 现词表。存量 avatar_json 不迁移、不回写，读取时换成现在的形状。
 * 与现词表同名的旧名字（capsule、squircle、cloud、diamond）直接按现词表解释，不列在这里。
 */
export const LEGACY_BOT_SHAPE_MAP: Record<string, BotShape> = {
  sphere: 'circle',
  cone: 'triangle',
  cube: 'squircle',
  freddy: 'ghost',
  sunee: 'hexagon',
  kirby: 'pebble',
  cloudee: 'cloud',
  onee: 'droplet',
  blob: 'circle',
  egg: 'pebble',
  wedge: 'triangle',
  hex: 'hexagon',
  teardrop: 'droplet',
  cylinder: 'capsule',
  mickey: 'cloud',
  cursor: 'droplet',
  strobi: 'circle'
}
