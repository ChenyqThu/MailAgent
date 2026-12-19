// 收集所有场景的旋钮声明（scenes/<id>/tokens.ts 里 defineKnobs 的导出）。只给调参面板与导出用。

import { type KnobGroup, isKnobGroup } from './knobs'

const modules = import.meta.glob<Record<string, unknown>>('../scenes/*/tokens.ts', { eager: true })

export const SCENE_KNOB_GROUPS: readonly KnobGroup[] = Object.entries(modules).flatMap(
  ([path, mod]) => {
    const dir = /\/scenes\/([^/]+)\/tokens\.ts$/.exec(path)?.[1]
    return Object.values(mod)
      .filter(isKnobGroup)
      .filter((group) => {
        if (group.scene === dir) return true
        console.warn(`[lab] ${path}：defineKnobs 的场景 id「${group.scene}」应等于目录名「${dir}」`)
        return false
      })
  }
)

export function knobGroupsFor(sceneId: string): KnobGroup[] {
  return SCENE_KNOB_GROUPS.filter((g) => g.scene === sceneId)
}
