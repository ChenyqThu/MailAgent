// 日历页的快捷键。单键走共享总线（useKeymapShortcut），G 开头的两键序列总线不认，自己在
// capture 阶段监听：命中第二键时 preventDefault，总线就不会把同一个字母再当单键执行一遍。
// 序列的第二个字母取自 keymap 的 spec（'g>d'），键位表仍是唯一来源。
//
// 除 Esc 外全部先问 calendarKeysYield：弹窗、菜单或写邮件浮窗盖在上面时，这些键不归日历。

import { useEffect } from 'react'
import { ChevronLeft, ChevronRight, Repeat } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { useRegisterPaletteCommands } from '@shared/components/command/registerPaletteCommands'
import { useKeymapPresence, useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { isEditableTarget } from '@shared/hooks/useShortcut'
import { getShortcutById, type ShortcutId } from '@shared/keymap'
import type { CalendarView } from '@shared/router-instance'
import { useCalendarView } from '@shared/state/calendar-view'
import { useComposeNewStore } from '@shared/state/compose-new'

interface ShortcutOpts {
  onView: (v: CalendarView) => void
  onToday: () => void
  onPrev: () => void
  onNext: () => void
  onSync: () => void
  /** 不传 = 没有写日历的能力。 */
  onNew?: () => void
  onNextEvent: () => void
  onPrevEvent: () => void
  /** 不传 = ↩ 现在不归页面（详情抽屉开着时 ↩ 是编辑，由抽屉自己接）。 */
  onOpenSelected?: () => void
}

const VIEW_SEQUENCES: ReadonlyArray<readonly [ShortcutId, CalendarView]> = [
  ['calViewDay', 'today'],
  ['calViewWeek', 'week'],
  ['calViewMonth', 'month'],
  ['calViewAgenda', 'agenda'],
  ['calViewRecurring', 'recurring']
]
/** 第二个字母 → 视图，按 keymap 的 'g>x' 取。 */
const VIEW_KEYS: Readonly<Record<string, CalendarView>> = Object.fromEntries(
  VIEW_SEQUENCES.map(([id, view]) => [getShortcutById(id)!.spec.split('>')[1], view])
)
const SEQUENCE_MS = 800

const LAYERS = '[role="dialog"], [role="alertdialog"], [role="menu"], [role="listbox"]'

function layerOf(target: EventTarget | null): Element | null {
  return target instanceof Element ? target.closest(LAYERS) : null
}

/** 日历快捷键现在要不要让位。日程详情抽屉不算遮挡：打开它也能继续换场、编辑、回复。 */
export function calendarKeysYield(target: EventTarget | null): boolean {
  // 不用 isComposerActive()：邮件页写了一半的回复离开后仍算「打开」，日历的键会一直失效。
  if (useCalendarView.getState().blockingOverlays > 0 || useComposeNewStore.getState().open) {
    return true
  }
  const layer = layerOf(target)
  return layer !== null && layer.closest('[data-ui-drawer]') !== layer.parentElement
}

/** 盖在日历上的弹层打开期间，日历快捷键全部让位。 */
export function useBlockCalendarKeys(open: boolean): void {
  const hold = useCalendarView((s) => s.holdBlockingOverlay)
  useEffect(() => (open ? hold() : undefined), [open, hold])
}

/** Enter 在这些元素上是「激活它」。 */
export function activatesOnEnter(target: EventTarget | null): boolean {
  return target instanceof Element && target.closest('button, a, [role="button"]') !== null
}

export function useCalendarShortcuts(opts: ShortcutOpts): void {
  const { t } = useTranslation()
  const { onView, onToday, onPrev, onNext, onSync, onNew } = opts
  const { onNextEvent, onPrevEvent, onOpenSelected } = opts
  const blocked = useCalendarView((s) => s.blockingOverlays > 0)

  // 页面层其余命令（新建、跳到今天、日 / 周 / 月 / 列表、同步）在 CalendarLayout 里登记。
  useRegisterPaletteCommands(
    'calendar-nav',
    [
      {
        id: 'prev',
        label: t('calendar.palette.prev', '上一段时间'),
        keywords: ['previous period back', '上一段 上一周 上个月'],
        icon: ChevronLeft,
        shortcut: 'calPrevNext',
        run: onPrev
      },
      {
        id: 'next',
        label: t('calendar.palette.next', '下一段时间'),
        keywords: ['next period forward', '下一段 下一周 下个月'],
        icon: ChevronRight,
        shortcut: 'calPrevNext',
        run: onNext
      },
      {
        id: 'viewRecurring',
        label: t('calendar.palette.viewRecurring', '切到周期会议视图'),
        keywords: ['recurring meetings view', '周期会议 视图'],
        icon: Repeat,
        shortcut: 'calViewRecurring',
        run: () => onView('recurring')
      }
    ],
    { title: t('calendar.palette.title', '日历'), level: 'page', enabled: !blocked }
  )

  const run = (evt: KeyboardEvent, action: () => void): boolean => {
    if (calendarKeysYield(evt.target)) return false
    evt.preventDefault()
    action()
    return true
  }

  useKeymapShortcut('calToday', (evt) => run(evt, onToday))
  useKeymapShortcut('calPrevNext', (evt) => run(evt, evt.key === 'ArrowLeft' ? onPrev : onNext))
  useKeymapShortcut('calNextEvent', (evt) => run(evt, onNextEvent))
  useKeymapShortcut('calPrevEvent', (evt) => run(evt, onPrevEvent))
  useKeymapShortcut('calNewEvent', (evt) => run(evt, onNew!), { enabled: onNew !== undefined })
  useKeymapShortcut(
    'calOpenSelected',
    (evt) => {
      if (activatesOnEnter(evt.target) || layerOf(evt.target) !== null) return false
      return run(evt, onOpenSelected!)
    },
    { enabled: onOpenSelected !== undefined }
  )
  useKeymapShortcut('calSync', (evt) => {
    // 让位时也要拦住，否则 ⌘R 会刷新整个窗口，正在填的表单就没了。
    evt.preventDefault()
    if (!calendarKeysYield(evt.target)) onSync()
    return true
  })

  useKeymapPresence([
    'calViewDay',
    'calViewWeek',
    'calViewMonth',
    'calViewAgenda',
    'calViewRecurring',
    'calClose'
  ])

  useEffect(() => {
    let pending: ReturnType<typeof setTimeout> | null = null
    const clear = (): void => {
      if (pending !== null) clearTimeout(pending)
      pending = null
    }

    const onKeyDown = (e: KeyboardEvent): void => {
      if (['Shift', 'Meta', 'Control', 'Alt'].includes(e.key)) return
      const waiting = pending !== null
      clear()
      if (e.metaKey || e.ctrlKey || e.altKey || e.isComposing) return
      if (isEditableTarget(e.target) || calendarKeysYield(e.target)) return

      const key = e.key.toLowerCase()
      if (key === 'g') {
        pending = setTimeout(clear, SEQUENCE_MS)
        return
      }
      if (!waiting || !/^[a-z]$/.test(key)) return
      // 序列里的第二个字母不管认不认识都吃掉，按错的 G J 不能变成「下一场」。
      e.preventDefault()
      const view = VIEW_KEYS[key]
      if (view) onView(view)
    }

    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      clear()
    }
  }, [onView])
}
