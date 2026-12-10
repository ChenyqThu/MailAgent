// 联系人档案里还没存上的文字（姓名、各字段、手记），按「联系人 + 字段」放在内存里，不落盘。
// 保存成功才清掉：保存失败、保存途中换到别的联系人、没来得及保存就离开页面，回来都还在。

import { useCallback, useEffect, useRef } from 'react'
import { create } from 'zustand'

import type { ContactLockableField } from '@shared/api/types/contact'

export type ContactDraftField = ContactLockableField | 'notes'

export interface ContactDraft {
  text: string
  /** editing = 正在输入；saving = 已提交等结果；failed = 没存上，界面给「重试」。 */
  status: 'editing' | 'saving' | 'failed'
}

const useDraftStore = create<{ drafts: Readonly<Record<string, ContactDraft>> }>(() => ({
  drafts: {}
}))

function keyOf(contactId: number, field: ContactDraftField): string {
  return `${contactId}:${field}`
}

function put(key: string, draft: ContactDraft | null): void {
  useDraftStore.setState(({ drafts }) => {
    const { [key]: _previous, ...rest } = drafts
    return { drafts: draft === null ? rest : { ...rest, [key]: draft } }
  })
}

export interface ContactDraftHandle {
  draft: ContactDraft | null
  edit(text: string): void
  discard(): void
  /** 保存草稿；内容和已保存的一样就直接丢掉。失败提示由 `save` 自己给。 */
  commit(): void
}

export function useContactDraft(
  contactId: number,
  field: ContactDraftField,
  saved: string | null,
  save: (text: string) => Promise<unknown>
): ContactDraftHandle {
  const key = keyOf(contactId, field)
  const draft = useDraftStore((state) => state.drafts[key]) ?? null
  const edit = useCallback((text: string) => put(key, { text, status: 'editing' }), [key])
  const discard = useCallback(() => put(key, null), [key])

  // 输入框没失焦就离开（⌘1-9 切页等）不会触发保存：改过的留着、回来按「没存上」显示，没改的丢掉。
  const savedRef = useRef(saved)
  useEffect(() => {
    savedRef.current = saved
  })
  useEffect(
    () => () => {
      const left = useDraftStore.getState().drafts[key]
      if (left?.status !== 'editing') return
      put(key, left.text === (savedRef.current ?? '') ? null : { ...left, status: 'failed' })
    },
    [key]
  )

  const commit = (): void => {
    const current = useDraftStore.getState().drafts[key]
    if (!current || current.status === 'saving') return
    const text = field === 'notes' ? current.text : current.text.trim()
    if (text === (saved ?? '')) {
      put(key, null)
      return
    }
    const saving: ContactDraft = { text, status: 'saving' }
    put(key, saving)
    // 等结果期间又改过（草稿已经换了一份）就不动它。
    const settle = (next: ContactDraft | null): void => {
      if (useDraftStore.getState().drafts[key] === saving) put(key, next)
    }
    save(text).then(
      () => settle(null),
      () => settle({ text, status: 'failed' })
    )
  }

  return { draft, edit, discard, commit }
}

/** 测试用：清空全部草稿。 */
export function resetContactDrafts(): void {
  useDraftStore.setState({ drafts: {} })
}
