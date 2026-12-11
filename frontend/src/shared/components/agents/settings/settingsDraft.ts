// 设置表单没保存的修改，按成员存在这里。表单随时会卸载（换成员、切到「执行」档、离开团队页），
// 放在组件 state 里就会跟着丢；成员列表上的「未保存」标记也从这里读。只在本次运行内保留。
//
// 每份草稿记着起草时的服务器值（base）。重新打开设置页时两者一致才直接恢复；不一致说明这位
// 成员在别处被改过，直接套用草稿会把别处的修改悄悄改回去，所以先放在一边，由用户决定。
import { useEffect } from 'react'
import { hashKey } from '@tanstack/react-query'
import { create } from 'zustand'

type Values = Record<string, unknown>

/** 某个字段的特殊规则。 */
export interface FieldRule<T> {
  /** 两个值算不算同一份内容，默认按 JSON 内容比较。 */
  same?: (a: T, b: T) => boolean
  /** 没改过的字段跟随服务器新值时怎么取值，默认直接用新值。 */
  follow?: (server: T, current: T) => T
}
type Rules = Record<string, FieldRule<unknown> | undefined>

interface Draft {
  base: Values
  values: Values
  /** 上次写入时看到的服务器值。和当前的不同 = 服务器那边变了。 */
  seen: Values
  /** 起草之后成员在别处被改过，暂不恢复的那些字段。 */
  held: Values | null
  /** 这份草稿是当前打开着的表单写的。 */
  live: boolean
  restored: boolean
  dirty: boolean
}

interface DraftView {
  base: Values
  values: Values
  held: Values | null
  restored: boolean
  /** 有字段还没从服务器加载到，暂时没法判断能不能恢复。 */
  waiting: boolean
}

const useDraftStore = create<{ drafts: Readonly<Record<string, Draft>> }>(() => ({ drafts: {} }))

/** 当前打开着的表单。保存可能在离开之后才返回，要据此决定草稿留不留。 */
const mounted = new Map<string, number>()

/** 新建自定义 Agent 的表单还没有 id，用这个键。 */
export const CREATE_DRAFT_KEY = '__create__'
/** 主 Agent 不是 report_agent 的一行，用这个键。 */
export const MAIN_DRAFT_KEY = '__main__'
/** 「事项跟进」同样没有自己的一行。 */
export const MATTER_FOLLOWUP_DRAFT_KEY = '__matter_followup__'

function same(rules: Rules, field: string, a: unknown, b: unknown): boolean {
  if (a === b) return true
  const rule = rules[field]?.same
  return rule ? rule(a, b) : hashKey([a]) === hashKey([b])
}

function touchedFields(rules: Rules, values: Values, base: Values): string[] {
  return Object.keys(values).filter((field) => !same(rules, field, values[field], base[field]))
}

function pick(values: Values, fields: string[]): Values {
  return Object.fromEntries(fields.map((field) => [field, values[field]]))
}

function viewOf(draft: Draft | undefined, server: Values, rules: Rules): DraftView {
  const clean = { base: server, values: server, held: null, restored: false, waiting: false }
  if (!draft) return clean
  const touched = touchedFields(rules, draft.values, draft.base)
  if (!draft.live && touched.length > 0) {
    const waiting = touched.some((field) => server[field] === undefined)
    const changedElsewhere = Object.keys(server).some(
      (field) =>
        server[field] !== undefined &&
        draft.base[field] !== undefined &&
        !same(rules, field, server[field], draft.base[field])
    )
    if (waiting || changedElsewhere) {
      const held = { ...draft.held, ...pick(draft.values, touched) }
      const pending = touchedFields(rules, held, server)
      return { ...clean, held: pending.length > 0 ? pick(held, pending) : null, waiting }
    }
  }
  const base: Values = {}
  const values: Values = {}
  for (const field of Object.keys(server)) {
    base[field] = draft.base[field]
    values[field] = draft.values[field]
    const next = server[field]
    if (next === undefined || same(rules, field, next, draft.seen[field])) continue
    base[field] = next
    if (!touched.includes(field)) {
      values[field] = rules[field]?.follow?.(next, draft.values[field]) ?? next
    }
  }
  return {
    base,
    values,
    held: draft.held,
    restored: draft.restored || (!draft.live && touched.length > 0),
    waiting: false
  }
}

function write(key: string, draft: Draft | null): void {
  useDraftStore.setState(({ drafts }) => {
    const { [key]: _previous, ...rest } = drafts
    return { drafts: draft ? { ...rest, [key]: draft } : rest }
  })
}

const draftOf = (key: string): Draft | undefined => useDraftStore.getState().drafts[key]

/** 这位成员有没有没保存的修改（含暂不恢复的那些）。 */
export function useHasUnsaved(key: string): boolean {
  return useDraftStore(({ drafts }) => {
    const draft = drafts[key]
    return draft !== undefined && (draft.dirty || draft.held !== null)
  })
}

/** 同 useHasUnsaved，在点击那一刻读。 */
export function hasUnsaved(key: string): boolean {
  const draft = draftOf(key)
  return draft !== undefined && (draft.dirty || draft.held !== null)
}

/** 丢掉草稿：Agent 被删除、新建完成时调用。 */
export function clearSettingsDraft(key: string): void {
  write(key, null)
}

export interface SettingsForm<V extends object> {
  values: V
  /** 各字段和已保存的值是否不同。 */
  dirty: { readonly [K in keyof V]: boolean }
  isDirty: boolean
  set(patch: Partial<V> | ((values: V) => Partial<V>)): void
  /** 保存成功后把这次存下的值登记为新的基准。保存期间继续改的内容仍算未保存。 */
  markSaved(saved: Partial<V>): void
  /** 'restored' = 已恢复上次没保存的修改；'conflict' = 成员在别处被改过，没有自动恢复。 */
  notice: 'restored' | 'conflict' | null
  /** 'conflict' 时把上次的修改套到当前配置上（没改过的字段保留别处的新值）。 */
  restoreHeld(): void
  /** 'conflict' 时只丢上次的修改；其余情况回到已保存的值。 */
  discard(): void
}

/**
 * 设置表单的状态，取代一个字段一个 `useState`。`server` 是按当前配置算出的初值，每次渲染
 * 都传最新的：没改过的字段自动跟随它。还没加载到的字段传 `undefined`。
 */
export function useSettingsForm<V extends object>(
  key: string,
  server: V,
  fieldRules: { [K in keyof V]?: FieldRule<V[K]> } = {}
): SettingsForm<V> {
  const serverValues = server as Values
  const rules = fieldRules as Rules
  const draft = useDraftStore(({ drafts }) => drafts[key])
  const view = viewOf(draft, serverValues, rules)
  const touched = new Set(touchedFields(rules, view.values, view.base))

  useEffect(() => {
    mounted.set(key, (mounted.get(key) ?? 0) + 1)
    return () => {
      mounted.set(key, (mounted.get(key) ?? 1) - 1)
      const left = draftOf(key)
      if (!left) return
      write(key, left.dirty || left.held ? { ...left, live: false } : null)
    }
  }, [key])

  const commit = (next: Pick<DraftView, 'base' | 'values' | 'held' | 'restored'>): void => {
    const dirty = touchedFields(rules, next.values, next.base).length > 0
    const live = (mounted.get(key) ?? 0) > 0
    write(key, live || dirty || next.held ? { ...next, seen: serverValues, live, dirty } : null)
  }
  const current = (): DraftView => viewOf(draftOf(key), serverValues, rules)

  return {
    values: view.values as V,
    dirty: Object.fromEntries(
      Object.keys(server).map((field) => [field, touched.has(field)])
    ) as SettingsForm<V>['dirty'],
    isDirty: touched.size > 0,
    set(patch) {
      const now = current()
      const changes = typeof patch === 'function' ? patch(now.values as V) : patch
      commit({ ...now, values: { ...now.values, ...changes } })
    },
    markSaved(saved) {
      // 保存途中草稿被清掉（关掉弹窗、删掉 Agent）：没有可登记的，否则旧内容会变成一份新草稿。
      if (!draftOf(key)) return
      const now = current()
      commit({ ...now, base: { ...now.base, ...saved }, restored: false })
    },
    notice: view.held && !view.waiting ? 'conflict' : view.restored ? 'restored' : null,
    restoreHeld() {
      const now = current()
      commit({ ...now, values: { ...now.values, ...now.held }, held: null })
    },
    discard() {
      const now = current()
      if (now.held) commit({ ...now, held: null })
      else commit({ ...now, values: now.base, restored: false })
    }
  }
}
