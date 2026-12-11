// 引导「功能」步的开关清单；完成页的摘要用同一份名称。

import type { IconName } from '../components'
import type { BackendKind } from '../ipc'

export interface PluginDef {
  key: string
  icon: IconName
  name: string
  desc: string
  core?: boolean
  needs?: string
  needsBackend?: BackendKind
  needCred?: boolean
  extDep?: string
}

export const PLUGINS: PluginDef[] = [
  {
    key: 'notion',
    icon: 'database',
    name: 'Notion 同步',
    desc: '把邮件同步到你的 Notion 数据库',
    core: true
  },
  {
    key: 'llm',
    icon: 'spark',
    name: 'AI 邮件预处理',
    desc: '收到新邮件后自动分类、概括，并给出处理建议',
    needCred: true
  },
  {
    key: 'calendar',
    icon: 'calendar',
    name: '日历同步',
    desc: '双向同步会议日程',
    needsBackend: 'davmail'
  }
]

export const enabledPluginNames = (plugins: Record<string, boolean>): string[] =>
  PLUGINS.filter((pl) => !pl.core && plugins[pl.key]).map((pl) => pl.name)
