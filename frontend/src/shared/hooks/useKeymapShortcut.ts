// 按键位表的 id 注册快捷键：spec 从 keymap.ts 取，同时登记「这一条现在有人接」，帮助面板据此
// 把当前页面的作用域排在最前。
//
// 选哪个：
//   - 一个动作既要按键又要进 ⌘K            → useKeymapAction(id, run)
//   - handler 要看 evt（方向、焦点在哪一行） → useKeymapShortcut(id, handler)，⌘K 命令另行登记
//   - 自己的 onKeyDown 里判断是不是某个键    → matchesKeymap(evt, id) + useKeymapPresence([id])

import { useCallback, useEffect, useRef, type RefObject } from 'react'
import { useTranslation } from 'react-i18next'

import { useRegisterPaletteCommands } from '@shared/components/command/registerPaletteCommands'
import {
  isSurfaceVisible,
  matchesSpec,
  rootOwnsTarget,
  useShortcut,
  type ShortcutHandler,
  type ShortcutOptions
} from '@shared/hooks/useShortcut'
import { getShortcutById, type ShortcutId, type ShortcutScope } from '@shared/keymap'

export { isSurfaceVisible }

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
 * 当前环境不接线的条目（web 版让给浏览器的键、缺平台能力的键）不绑键。
 *
 * @example
 *   useKeymapShortcut('mattersNew', openCreate, { enabled: !dialogOpen })
 *   // 同一个键在两个面板各挂一份：按焦点所在的面板分流
 *   useKeymapShortcut('groupStop', stopByKey, { enabled: canStop, root: timelineRef })
 */
export function useKeymapShortcut(
  id: ShortcutId,
  handler: ShortcutHandler,
  opts: ShortcutOptions = {}
): void {
  const def = getShortcutById(id)
  const wired = def?.wired === true
  useShortcut(wired ? def.spec : '', handler, opts)
  useKeymapPresence([id], wired && opts.enabled !== false)
}

/**
 * 自己的 onKeyDown 里判断「这次按键是不是键位表的这一条」，代替手写 `e.key === … && e.metaKey`。
 * 只比键：焦点、输入框让路这些仍由调用方决定。输入法选词中的按键、没接线的条目恒为 false。
 *
 * @example
 *   onKeyDown={(e) => { if (matchesKeymap(e, 'mattersSubmit')) submit() }}
 */
export function matchesKeymap(evt: KeyboardEvent | React.KeyboardEvent, id: ShortcutId): boolean {
  const native = 'nativeEvent' in evt ? evt.nativeEvent : evt
  if (native.isComposing) return false
  const def = getShortcutById(id)
  return def?.wired === true && matchesSpec(native, def.spec)
}

export type KeymapTarget =
  /** 焦点在列表的一行上（行元素带 `data-keymap-row="<id>"`，焦点在行内的按钮上也算）。 */
  | { kind: 'row'; id: string; el: HTMLElement }
  /** 焦点在区域内的别处，或落在 <body>：作用于打开的对象。 */
  | { kind: 'object' }

/**
 * 单键对象动作作用于谁：焦点在列表行上就是那一行，否则是打开的对象；焦点在 `root` 之外返回 null
 * （不响应）。和 `useKeymapShortcut(..., { root })` 搭配用。
 *
 * @example
 *   useKeymapShortcut('mattersArchive', (evt) => {
 *     const target = keymapTarget(evt, paneRef.current)
 *     if (target === null) return false
 *     archive(target.kind === 'row' ? target.id : openMatterId)
 *     return true
 *   }, { root: paneRef })
 */
export function keymapTarget(
  evt: KeyboardEvent | React.KeyboardEvent,
  root: HTMLElement | null
): KeymapTarget | null {
  const { target } = 'nativeEvent' in evt ? evt.nativeEvent : evt
  if (root === null || !rootOwnsTarget(root, target)) return null
  const row = target instanceof Element ? target.closest<HTMLElement>('[data-keymap-row]') : null
  if (row !== null && root.contains(row)) {
    return { kind: 'row', id: row.dataset.keymapRow ?? '', el: row }
  }
  return { kind: 'object' }
}

/**
 * 行菜单里的键位标注：只有这一行就是按键的作用对象（当前打开或聚焦的那行）时才标。
 *
 * @example
 *   { kind: 'action', label, shortcutId: rowMenuShortcut('toggleRead', email.id === activeId), … }
 */
export function rowMenuShortcut(id: ShortcutId, isKeyTarget: boolean): ShortcutId | undefined {
  return isKeyTarget ? id : undefined
}

export interface KeymapActionOptions {
  /** 默认 true。false 时按键不响应，⌘K 里也不出现。 */
  enabled?: boolean
  allowInEditable?: boolean
  /** 动作所属的区域：焦点在区域外不响应；区域看不见时按键不响应、⌘K 里不出现。 */
  root?: RefObject<HTMLElement | null>
  /** ⌘K 里的命令名，已翻译。默认取 `palette.keymap.<id>`。 */
  paletteLabel?: string
  /** ⌘K 里的组标题，已翻译。默认是这条键位所在作用域的名字。 */
  paletteGroupTitle?: string
}

/**
 * 一次登记一个动作的按键和 ⌘K 命令（键位表里 `surface.palette: 'auto'` 的条目用它）。
 * `run` 不收 KeyboardEvent：要按 evt 区分方向或目标行的，用 useKeymapShortcut 并手工登记命令。
 * 页面另外手工登记了带同一个 `shortcut` 的命令时，⌘K 里只留手工那条。
 *
 * @example
 *   useKeymapAction('filterUnread', toggleUnread)
 *   useKeymapAction('mattersArchive', archive, { enabled: canArchive, root: paneRef })
 */
export function useKeymapAction(
  id: ShortcutId,
  run: () => void | Promise<void>,
  opts: KeymapActionOptions = {}
): void {
  const { t } = useTranslation()
  const { enabled = true, allowInEditable, root, paletteLabel, paletteGroupTitle } = opts
  const latest = useRef(run)
  useEffect(() => {
    latest.current = run
  })
  const onKey = useCallback((evt: KeyboardEvent): boolean => {
    evt.preventDefault()
    void latest.current()
    return true
  }, [])
  useKeymapShortcut(id, onKey, { enabled, allowInEditable, root })

  const def = getShortcutById(id)
  const scope = def?.scope ?? 'global'
  useRegisterPaletteCommands(
    `keymap:${id}`,
    [
      {
        id: `keymap:${id}`,
        label: paletteLabel ?? t(`palette.keymap.${id}`),
        shortcut: id,
        requires: def?.requires,
        run: () => latest.current()
      }
    ],
    {
      title: paletteGroupTitle ?? t(`shortcutHelp.scope.${scope}`),
      level: scope === 'global' ? 'page' : 'object',
      enabled,
      root,
      source: 'keymap'
    }
  )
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
