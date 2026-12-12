// 事项清单的分组、排序和方向跨重启记住：它们是设一次就很少再动的显示设置。范围、筛选和搜索词
// 不记（带着筛选重启会看到一个空列表，见 matterWorkspaceStore 文件头）。
// 单独成模块的原因同 matterLastSelected：测试里只能整个替换掉它，绕开取不到 localStorage 的环境。

import { MATTER_GROUP_MODES, MATTER_SORTS } from './matterListQuery'
import type { MatterListQuery } from './matterListQuery'

const MATTER_DISPLAY_PREFS_STORAGE_KEY = 'matters:displayPrefs'

export type MatterDisplayPrefs = Pick<MatterListQuery, 'group' | 'sort' | 'dir'>

export function readMatterDisplayPrefs(): Partial<MatterDisplayPrefs> {
  try {
    if (typeof localStorage === 'undefined') return {}
    const raw = localStorage.getItem(MATTER_DISPLAY_PREFS_STORAGE_KEY)
    if (!raw) return {}
    const value = JSON.parse(raw) as Partial<Record<keyof MatterDisplayPrefs, unknown>>
    const prefs: Partial<MatterDisplayPrefs> = {}
    // 旧版本存下的、已经不存在的分组或排序项直接忽略。
    const group = MATTER_GROUP_MODES.find((mode) => mode === value.group)
    const sort = MATTER_SORTS.find((key) => key === value.sort)
    if (group) prefs.group = group
    if (sort) prefs.sort = sort
    if (value.dir === 'default' || value.dir === 'reverse') prefs.dir = value.dir
    return prefs
  } catch {
    return {}
  }
}

export function writeMatterDisplayPrefs(prefs: MatterDisplayPrefs): void {
  try {
    if (typeof localStorage === 'undefined') return
    localStorage.setItem(MATTER_DISPLAY_PREFS_STORAGE_KEY, JSON.stringify(prefs))
  } catch {
    // localStorage unavailable — the display settings still apply for this session.
  }
}
