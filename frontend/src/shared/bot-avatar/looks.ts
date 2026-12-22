// bot 头像 —— 画法与表情词表。
// 两个数组是跨语言一致性检查（tests/config/test_bot_avatar_vocab_parity.py）的抽取源，
// 保持 `[...] as const` 字面量写法。

export const BOT_AVATAR_STYLES = ['flat', 'plush'] as const

export type BotStyle = (typeof BOT_AVATAR_STYLES)[number]

export const BOT_AVATAR_EXPRESSIONS = [
  'neutral',
  'surprised',
  'happy',
  'angry',
  'sad',
  'wary',
  'unimpressed',
  'sleepy'
] as const

export type BotExpressionName = (typeof BOT_AVATAR_EXPRESSIONS)[number]
