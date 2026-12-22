// 两个子代理共用的约定。改这里要先同步对方。

/** 助手状态，八种，和产品里的 AssistantState 同名同义 */
export type BotState =
  | 'resting' // 待命
  | 'checking' // 查看中
  | 'running' // 执行中
  | 'drafting' // 写稿中
  | 'waiting' // 等我
  | 'done' // 完成
  | 'stuck' // 卡住
  | 'error' // 出错

export interface BotLook {
  /** 不写就是扁平 */
  style?: 'flat' | 'plush'
  shape?: string
  color?: string
  expression?: string
}

export interface BotProps {
  look: BotLook
  state?: BotState
  /** 视觉直径（像素）。组件自己抵消素材四周的留白，传 24 看上去就是 24 */
  size?: number
  /** 只有显式声明才动；一屏同时动的不超过 4 个 */
  live?: boolean
  /** 跟随指针，只在 live 时有效 */
  follow?: boolean
  title?: string
}

export interface Agent {
  id: string
  name: string
  role: string
  look: BotLook
}
