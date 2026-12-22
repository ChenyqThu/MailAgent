// bot 头像 —— 由 agent_id 派生默认外观，以及 legacy oreo 生成式行的映射。
// avatar_json = NULL 的行不落库，外观每次都从 id 算；golden 值钉在
// tests/shared/bot-avatar/random.test.ts，改算法就是给所有没选过头像的 agent 换脸。

import { BOT_AVATAR_COLORS } from './colors'
import type { BotShape } from './shapes'
import type { BotAvatarBotConfig } from './types'

/** 派生用的形状，顺序和个数都参与取模。只用这九种，不随词表扩充，已有 agent 的默认形状才稳定 */
const DERIVED_SHAPES: readonly BotShape[] = [
  'circle',
  'capsule',
  'triangle',
  'squircle',
  'ghost',
  'hexagon',
  'pebble',
  'cloud',
  'droplet'
]

/** FNV-1a 32-bit */
function hashText(value: string): number {
  let hash = 0x811c9dc5
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/** 空 id 的兜底种子文本 */
const FALLBACK_SEED_TEXT = 'mailagent'

function fromSeed(seed: number): BotAvatarBotConfig {
  return {
    type: 'bot',
    shape: DERIVED_SHAPES[seed % DERIVED_SHAPES.length],
    // 除法去相关：直接双取模会让 shape 与 color 强相关（同余耦合）
    color: BOT_AVATAR_COLORS[Math.floor(seed / DERIVED_SHAPES.length) % BOT_AVATAR_COLORS.length]
  }
}

/**
 * agent_id → 默认外观（avatar_json = NULL 行）。同 id 恒同结果。
 */
export function deriveBotAvatar(agentId: string): BotAvatarBotConfig {
  return fromSeed(hashText(agentId || FALLBACK_SEED_TEXT))
}

/** legacy oreo 生成式行的最小形状（wire.py 生成式分支的三键；variant_id 可缺省） */
export interface LegacyGeneratedAvatarLike {
  shape: string
  palette: string
  variant_id?: string | null
}

/**
 * legacy oreo `{shape, palette}` → bot 外观的确定性映射（读取时换算，存量行不迁移）。
 * variant_id 有意不进 hash：oreo 的 variant 只是同 shape/palette 内的几何微扰，
 * 让同一 shape+palette 的 agent 映射后同脸。
 */
export function mapLegacyGeneratedToBot(config: LegacyGeneratedAvatarLike): BotAvatarBotConfig {
  return fromSeed(hashText(`${config.shape}:${config.palette}`))
}
