// 会悄悄改动收件人的两个操作都给出说明，8 秒内可撤销：清空抄送 / 密送、在正文里 @ 联系人。

import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { ContactSuggestion } from '@shared/api/types'
import { offerUndo } from '@shared/lib/deferredCommit'
import { useToastStore } from '@shared/state/toast'

export type RecipientKey = 'to' | 'cc' | 'bcc'

interface UseRecipientUndoOpts {
  /** 此刻三栏里的地址。 */
  recipientsRef: React.RefObject<Record<RecipientKey, readonly string[]>>
  update: (field: RecipientKey, next: (prev: string[]) => string[]) => void
  setVisible: (field: 'cc' | 'bcc', visible: boolean) => void
  markDirty: () => void
  /** 已经交出去发送：这时再改收件人不会生效，撤销提示要收掉。 */
  sending: boolean
}

export interface RecipientUndoController {
  /** 收起抄送或密送，里面的人一并移除。 */
  collapse: (field: 'cc' | 'bcc') => void
  addMentioned: (contact: ContactSuggestion) => void
  /** 刚因为 @ 加进收件人的地址，用来高亮一下。 */
  justAdded: string | null
}

export function useRecipientUndo({
  recipientsRef,
  update,
  setVisible,
  markDirty,
  sending
}: UseRecipientUndoOpts): RecipientUndoController {
  const { t } = useTranslation()
  const toastsRef = useRef(new Set<number>())
  const mentionRef = useRef<{ toastId: number; added: readonly string[] } | null>(null)
  const [justAdded, setJustAdded] = useState<string | null>(null)

  const closeToasts = useCallback((): void => {
    for (const id of toastsRef.current) useToastStore.getState().dismiss(id)
    toastsRef.current.clear()
  }, [])
  useEffect(() => closeToasts, [closeToasts])
  useEffect(() => {
    if (sending) closeToasts()
  }, [sending, closeToasts])

  const offer = useCallback((title: string, undo: () => void): number => {
    const id = offerUndo({ title, undo })
    toastsRef.current.add(id)
    return id
  }, [])

  const collapse = useCallback(
    (field: 'cc' | 'bcc'): void => {
      const removed = recipientsRef.current[field]
      setVisible(field, false)
      if (removed.length === 0) return
      update(field, () => [])
      markDirty()
      offer(
        t(field === 'cc' ? 'compose.toast.ccCleared' : 'compose.toast.bccCleared', {
          n: removed.length
        }),
        () => {
          // 这期间可能又把其中几位填到了别的栏。
          const { to, cc, bcc } = recipientsRef.current
          const taken = new Set([...to, ...cc, ...bcc].map((v) => v.toLowerCase()))
          const back = removed.filter((v) => !taken.has(v.toLowerCase()))
          update(field, (prev) => [...back, ...prev])
          setVisible(field, true)
          markDirty()
        }
      )
    },
    [recipientsRef, setVisible, update, markDirty, offer, t]
  )

  const addMentioned = useCallback(
    (contact: ContactSuggestion): void => {
      const addr = contact.email.trim()
      if (!addr) return
      const same = (v: string): boolean => v.toLowerCase() === addr.toLowerCase()
      const { to, cc, bcc } = recipientsRef.current
      if ([...to, ...cc, ...bcc].some(same)) return
      update('to', (prev) => (prev.some(same) ? prev : [...prev, addr]))
      markDirty()
      setJustAdded(addr)

      const last = mentionRef.current
      const { items, dismiss } = useToastStore.getState()
      const showing = last !== null && items.some((i) => i.id === last.toastId)
      if (showing) dismiss(last.toastId)
      const added = showing ? [...last.added, addr] : [addr]
      const toastId = offer(
        added.length === 1
          ? t('compose.toast.mentionAdded', { name: contact.name || addr })
          : t('compose.toast.mentionAddedMany', { n: added.length }),
        () => {
          update('to', (prev) => prev.filter((v) => !added.includes(v)))
          markDirty()
        }
      )
      mentionRef.current = { toastId, added }
    },
    [recipientsRef, update, markDirty, offer, t]
  )

  return { collapse, addMentioned, justAdded }
}
