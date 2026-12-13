// ⌘K 的上下文命令：页面把「眼前这个对象能做什么」登记进来，命令面板读。
// 页面不直接用本 store，用 components/command/paletteCommands.ts 的 useRegisterPaletteCommands。

import type { ComponentType, RefObject } from 'react'
import { create } from 'zustand'

import { isSurfaceVisible } from '@shared/hooks/useShortcut'
import { SHORTCUTS, type ShortcutId } from '@shared/keymap'
import { caps, type CapId } from '@shared/lib/caps'

/** 一条命令。只有数据和 run，别处（如行的右键菜单）可以直接复用同一份列表。 */
export interface PaletteCommand {
  /** 在所属 scope 内唯一。 */
  id: string
  label: string
  /** 只参与匹配、不显示：同义词，以及另一种界面语言的说法。 */
  keywords?: readonly string[]
  /** 按标题打开某个对象的命令：只比对 `titles[index]`，label 里的「打开对话」不参与。`titles` 是
   *  同类对象的全部标题，用来限制一次最多列几条。 */
  title?: { titles: readonly string[]; index: number }
  icon?: ComponentType<{ size?: number; strokeWidth?: number }>
  shortcut?: ShortcutId
  /** false = 现在做不了，面板里不出现。 */
  enabled?: boolean
  /** 依赖的平台能力；当前环境没有时面板里不出现。 */
  requires?: CapId
  run(): void | Promise<void>
}

/** 这条命令现在能不能出现在面板里。 */
export function isPaletteCommandAvailable(command: PaletteCommand): boolean {
  return command.enabled !== false && (command.requires === undefined || caps[command.requires])
}

/** object = 眼前的对象（一封邮件、一个事项）；page = 当前页面。面板按这个顺序排。 */
export type PaletteCommandLevel = 'object' | 'page'

export interface PaletteCommandRegistration {
  key: string
  level: PaletteCommandLevel
  /** 组标题，如「这封邮件 · 主题」。 */
  title: string
  commands: readonly PaletteCommand[]
  /** 'surface'（默认）= 页面手工登记；'keymap' = useKeymapAction 随按键一起登记的。 */
  source?: 'surface' | 'keymap'
  /** 登记这组命令的区域。区域看不见时（标签页切走、面板收起）这组命令不出现。 */
  root?: RefObject<HTMLElement | null>
}

/**
 * 面板实际要列的命令组：
 * - 区域看不见的组去掉；
 * - 随按键登记的命令（source 'keymap'），如果同一个键位已经有手工登记的命令，就让给手工那条
 *   （它带着对象名和数量）；两处登记同一个键位时只留最近的一处；
 * - 剩下的随按键登记的命令按「层级 + 组标题」并成一组，排在手工登记的组后面，组内按键位表的顺序。
 */
export function selectPaletteGroups(
  registrations: readonly PaletteCommandRegistration[]
): PaletteCommandRegistration[] {
  const visible = registrations.filter(
    (registration) => registration.root === undefined || isSurfaceVisible(registration.root.current)
  )
  const surface = visible.filter((registration) => registration.source !== 'keymap')
  const taken = new Set<ShortcutId>(
    surface.flatMap(({ commands }) => commands.flatMap((command) => command.shortcut ?? []))
  )
  const merged = new Map<string, PaletteCommandRegistration & { commands: PaletteCommand[] }>()
  for (const registration of visible) {
    if (registration.source !== 'keymap') continue
    for (const command of registration.commands) {
      if (command.shortcut !== undefined) {
        if (taken.has(command.shortcut)) continue
        taken.add(command.shortcut)
      }
      const groupKey = `keymap:${registration.level}:${registration.title}`
      const group = merged.get(groupKey)
      if (group) group.commands.push(command)
      else merged.set(groupKey, { ...registration, key: groupKey, commands: [command] })
    }
  }
  const order = (command: PaletteCommand): number =>
    SHORTCUTS.findIndex((def) => def.id === command.shortcut)
  for (const group of merged.values()) group.commands.sort((a, b) => order(a) - order(b))
  return [...surface, ...merged.values()]
}

interface CommandContextStore {
  registrations: readonly PaletteCommandRegistration[]
  /** 新登记的排在最前；同一个 key 再次登记时原位替换。 */
  register(next: PaletteCommandRegistration): void
  unregister(key: string): void
}

export const useCommandContext = create<CommandContextStore>((set) => ({
  registrations: [],
  register: (next) =>
    set(({ registrations }) => ({
      registrations: registrations.some((r) => r.key === next.key)
        ? registrations.map((r) => (r.key === next.key ? next : r))
        : [next, ...registrations]
    })),
  unregister: (key) =>
    set((state) =>
      state.registrations.some((r) => r.key === key)
        ? { registrations: state.registrations.filter((r) => r.key !== key) }
        : state
    )
}))
