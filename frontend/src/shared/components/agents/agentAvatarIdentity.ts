import type {
  AgentAvatarBot,
  AgentAvatarConfig,
  AgentAvatarGenerated,
  AgentAvatarImage
} from '@shared/api/types'
import { deriveBotAvatar, mapLegacyGeneratedToBot } from '@shared/bot-avatar/random'
import { BOT_AVATAR_COLORS } from '@shared/bot-avatar/colors'
import { BOT_AVATAR_SHAPES, LEGACY_BOT_SHAPE_MAP } from '@shared/bot-avatar/shapes'

const BOT_SHAPE_IDS = new Set<string>(BOT_AVATAR_SHAPES)
const BOT_COLOR_IDS = new Set<string>(BOT_AVATAR_COLORS)

/** 官方助手形象：主 agent 未配置头像时的全局回落（chat 回合头像 / 面板头 / 设置主 Agent 卡）。 */
export const OFFICIAL_ASSISTANT_AVATAR: AgentAvatarBot = {
  type: 'bot',
  shape: 'circle',
  color: 'orange'
}

/** legacy oreo 生成式行的 shape 词表（wire.py 生成式分支的六值白名单，已冻结——
 *  oreo 渲染链退役后仅存量行判别用，不是 bot 词表的手抄）。 */
const LEGACY_OREO_SHAPES = new Set(['bloom', 'silk', 'flare', 'nova', 'void', 'jade'])

/** 上传态判别（WP7）。data URI 形状不对 = 当没有头像（回落生成式），绝不拿坏 src 去渲染
 *  图片元素 —— 那会在列表里留一排碎图占位框。 */
export function isAgentAvatarImage(config?: AgentAvatarConfig | null): config is AgentAvatarImage {
  return (
    !!config &&
    config.type === 'image' &&
    typeof config.data === 'string' &&
    /^data:image\/(?:webp|png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/.test(config.data)
  )
}

/** 存量 oreo 生成式行判别：无 type 键（或显式 'generated'）+ 合法六值 shape + 非空 palette。
 *  后端写侧（wire.py）保证存量行满足此形状；不满足即坏值，走 id 派生。 */
function isLegacyGenerated(config: AgentAvatarConfig): config is AgentAvatarGenerated {
  if (config.type !== undefined && config.type !== 'generated') return false
  const candidate = config as AgentAvatarGenerated
  return (
    typeof candidate.shape === 'string' &&
    LEGACY_OREO_SHAPES.has(candidate.shape) &&
    typeof candidate.palette === 'string' &&
    candidate.palette.length > 0
  )
}

/** 身份解析：**恒返回 bot config**。
 *  - `type:'bot'` 合法原样返回；旧形状名经 LEGACY_BOT_SHAPE_MAP 换成现词表（存量行不迁移
 *    不回写）；形状或颜色越域回落 id 派生；
 *  - legacy oreo 生成式行 → `mapLegacyGeneratedToBot` 确定性换脸（同 shape+palette 恒同脸）；
 *  - `type:'image'` / 坏值 / null → `deriveBotAvatar(agentId)`。上传态没有 shape/color 可言，
 *    编辑器的各个网格需要一个可高亮的基底，从 id 派生最符合直觉；
 *    上传态的渲染判别走 ``isAgentAvatarImage``，与本函数正交。 */
export function resolveAgentAvatar(
  agentId: string,
  config?: AgentAvatarConfig | null
): AgentAvatarBot {
  if (config && config.type === 'bot') {
    if (!BOT_COLOR_IDS.has(config.color)) return deriveBotAvatar(agentId)
    if (BOT_SHAPE_IDS.has(config.shape)) return config
    const shape = LEGACY_BOT_SHAPE_MAP[config.shape]
    return shape ? { ...config, shape } : deriveBotAvatar(agentId)
  }
  if (config && config.type !== 'image' && isLegacyGenerated(config)) {
    return mapLegacyGeneratedToBot(config)
  }
  return deriveBotAvatar(agentId)
}

/** 主助手画成什么样：上传图给 imageSrc；没有配置过、或不是 bot 时 look 是官方形象 */
export function assistantAppearance(avatar: AgentAvatarConfig | null): {
  look: AgentAvatarBot
  imageSrc: string | undefined
} {
  return {
    look: avatar?.type === 'bot' ? resolveAgentAvatar('main', avatar) : OFFICIAL_ASSISTANT_AVATAR,
    imageSrc: isAgentAvatarImage(avatar) ? avatar.data : undefined
  }
}
