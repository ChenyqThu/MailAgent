// ⌘K 的上下文命令：页面把「眼前这个对象能做什么」登记进来，命令面板读。
// 页面不直接用本 store，用 components/command/paletteCommands.ts 的 useRegisterPaletteCommands。

import type { ComponentType } from 'react'
import { create } from 'zustand'

import type { ShortcutId } from '@shared/keymap'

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
  run(): void | Promise<void>
}

/** object = 眼前的对象（一封邮件、一个事项）；page = 当前页面。面板按这个顺序排。 */
export type PaletteCommandLevel = 'object' | 'page'

export interface PaletteCommandRegistration {
  key: string
  level: PaletteCommandLevel
  /** 组标题，如「这封邮件 · 主题」。 */
  title: string
  commands: readonly PaletteCommand[]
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
