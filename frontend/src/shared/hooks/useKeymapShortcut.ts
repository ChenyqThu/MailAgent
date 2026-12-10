// 按键位表的 id 注册快捷键：spec 从 keymap.ts 取，同时登记「这一条现在有人接」，帮助面板据此
// 把当前页面的作用域排在最前。

import { useEffect } from 'react'

import { useShortcut, type ShortcutHandler, type ShortcutOptions } from '@shared/hooks/useShortcut'
import { getShortcutById, type ShortcutId, type ShortcutScope } from '@shared/keymap'

const live = new Map<string, number>()

/** 只登记、不绑键。给自己处理按键的地方用（弹层的 onKeyDown、G 前缀序列、第三方输入框）。 */
export function useKeymapPresence(ids: ReadonlyArray<ShortcutId>, enabled = true): void {
  // 调用方多半传内联数组，按内容而不是引用做依赖。
  const key = ids.join(' ')
  useEffect(() => {
    if (!enabled) return
    const list = key.split(' ')
    for (const id of list) live.set(id, (live.get(id) ?? 0) + 1)
    return () => {
      for (const id of list) {
        const rest = (live.get(id) ?? 0) - 1
        if (rest > 0) live.set(id, rest)
        else live.delete(id)
      }
    }
  }, [key, enabled])
}

/**
 * 注册键位表里的一条快捷键。handler 返回 true 表示已处理，不再交给更早注册的同键 handler。
 *
 * @example
 *   useKeymapShortcut('mattersNew', openCreate, { enabled: !dialogOpen })
 */
export function useKeymapShortcut(
  id: ShortcutId,
  handler: ShortcutHandler,
  opts: ShortcutOptions = {}
): void {
  useShortcut(getShortcutById(id)?.spec ?? '', handler, opts)
  useKeymapPresence([id], opts.enabled)
}

/** 此刻有快捷键在场的作用域（不含 global）。 */
export function liveShortcutScopes(): ReadonlySet<ShortcutScope> {
  const scopes = new Set<ShortcutScope>()
  for (const id of live.keys()) {
    const scope = getShortcutById(id)?.scope
    if (scope !== undefined && scope !== 'global') scopes.add(scope)
  }
  return scopes
}
