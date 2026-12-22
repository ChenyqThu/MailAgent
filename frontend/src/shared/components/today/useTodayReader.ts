// 今日页侧边开着哪一条、怎么换到下一条。侧边只显示，不改邮件页选中的那封。

import { useEffect, useRef, useState, type RefObject } from 'react'
import { flushSync } from 'react-dom'

import { registerInPlaceEmail } from '@shared/components/email/compose/reopenCompose'
import { closeCompose, useComposeStore } from '@shared/state/compose'

import type { TodaySectionItem } from './todaySections'
import { findTodayRow, handOffRowFocus } from './useTodayShortcuts'

interface OpenReader {
  /** 打开时那一行的样子；行后来从列表里没了，侧边照样开着。 */
  item: TodaySectionItem
  /** 这一行在待回复里的位置，行没了以后按它算上一条、下一条。 */
  index: number
  /** 「去回复」：直接进入回复。 */
  replyRequest: { internalId: number } | null
  /** 这封信已经交给邮件页，侧边里不再显示它。 */
  handedOff?: boolean
}

export interface TodayReaderController {
  item: TodaySectionItem | null
  /** 侧边里那封信的编号；没开或开着 Teams 是 null。 */
  mailId: number | null
  replyRequest: { internalId: number } | null
  handedOff: boolean
  prev: TodaySectionItem | null
  next: TodaySectionItem | null
  open(item: TodaySectionItem, opts?: { reply?: boolean }): void
  /** 关掉，焦点回到原来那一行。 */
  close(): void
  /** 这一行处理完了，在它从列表里消失之前调用：侧边正开着它就换到下一条，没有下一条就关掉。 */
  leave(rowId: string): void
  /** 要去邮件页接着看：回复面板现在就卸载，把写了一半的内容存进那边的标签。 */
  handOff(): void
  /** 在侧边里开过的这封信属于哪一行，处理掉以后也查得到。 */
  rowOf(internalId: number): TodaySectionItem | undefined
  /** 正在侧边里写回复。只是翻到、还没碰过的不算。 */
  isWriting(): boolean
}

function mailIdOf(item: TodaySectionItem | null | undefined): number | null {
  return item?.link.kind === 'mail' ? item.link.internalId : null
}

export function useTodayReader(
  rootRef: RefObject<HTMLElement | null>,
  reply: readonly TodaySectionItem[]
): TodayReaderController {
  const [reader, setReader] = useState<OpenReader | null>(null)
  const at = reader === null ? -1 : reply.findIndex((row) => row.id === reader.item.id)
  if (reader !== null && at >= 0 && at !== reader.index) setReader({ ...reader, index: at })

  const mailId = mailIdOf(reader?.item)
  /** 在侧边里开过的信：处理掉以后已经不在列表里，撤销发送时靠它找回来。 */
  const opened = useRef(new Map<number, TodaySectionItem>())

  const open: TodayReaderController['open'] = (item, { reply: startReply = false } = {}) => {
    const id = mailIdOf(item)
    if (id !== null) opened.current.set(id, item)
    setReader({
      item,
      index: Math.max(
        0,
        reply.findIndex((row) => row.id === item.id)
      ),
      replyRequest: startReply && id !== null ? { internalId: id } : null
    })
    findTodayRow(rootRef.current, item.id)?.scrollIntoView({ block: 'nearest' })
  }

  const shut = (): void => {
    // 回复面板卸载时自己把写了一半的内容交出来。
    const { open: composing, internalId } = useComposeStore.getState()
    if (composing && internalId === mailId) closeCompose()
    setReader(null)
  }

  const openRef = useRef(open)
  useEffect(() => {
    openRef.current = open
  })
  const isOpen = reader !== null
  useEffect(() => {
    if (!isOpen) return
    return registerInPlaceEmail((internalId) => {
      const item = opened.current.get(internalId)
      if (item === undefined) return false
      openRef.current(item)
      return true
    })
  }, [isOpen])

  const next = reader === null ? null : (reply[at >= 0 ? at + 1 : reader.index] ?? null)
  return {
    item: reader?.item ?? null,
    mailId,
    replyRequest: reader?.replyRequest ?? null,
    handedOff: reader?.handedOff === true,
    prev: reader === null ? null : (reply[(at >= 0 ? at : reader.index) - 1] ?? null),
    next,
    open,
    close: () => {
      if (reader === null) return
      const row = findTodayRow(rootRef.current, reader.item.id) ?? rootRef.current
      shut()
      row?.focus()
    },
    leave: (rowId) => {
      const root = rootRef.current
      const inList = root?.contains(document.activeElement) === true
      if (reader === null || reader.item.id !== rowId) {
        handOffRowFocus(root, rowId)
        return
      }
      if (next === null) {
        shut()
        handOffRowFocus(root, rowId)
        return
      }
      open(next)
      if (inList) {
        handOffRowFocus(root, rowId)
        return
      }
      // 侧边里的按钮还在就留在那里，接着处理下一封；焦点随回复面板一起没了才还给列表。
      requestAnimationFrame(() => {
        const active = document.activeElement
        if (active === null || active === document.body) findTodayRow(root, next.id)?.focus()
      })
    },
    handOff: () => {
      if (reader === null) return
      flushSync(() => setReader({ ...reader, handedOff: true }))
      const { open: composing, internalId } = useComposeStore.getState()
      if (composing && internalId === mailId) closeCompose()
    },
    rowOf: (internalId) => opened.current.get(internalId),
    isWriting: () => {
      const { open: composing, internalId, passingBy } = useComposeStore.getState()
      return composing && !passingBy && mailId !== null && internalId === mailId
    }
  }
}
