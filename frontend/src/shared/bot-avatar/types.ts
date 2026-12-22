// bot 头像 —— 共享类型出口。各词表的类型定义在各自的数据文件里。

import type { BotColor } from './colors'
import type { BotExpressionName, BotStyle } from './looks'
import type { BotShape } from './shapes'

export type { BotColor, BotExpressionName, BotShape, BotStyle }

/** avatar_json 的 bot 一种。词表与 src/reports/wire.py 的白名单一致（有一致性检查）。 */
export interface BotAvatarBotConfig {
  type: 'bot'
  shape: BotShape
  color: BotColor
  /** 不写就是 flat */
  style?: BotStyle
  /** 不写就是 neutral */
  expression?: BotExpressionName
}

/** 外观，不带 kind 判别键 */
export type BotLook = Omit<BotAvatarBotConfig, 'type'>
