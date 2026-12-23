// Sprint 20 — 报告内 email_item 点击 → 溯源右侧栏。
// 展示 AI 字段（数据已在 block 内，无需额外取数）+ 两个溯源动作：
//   • 在 Notion 打开 → shell:openExternal(notion_url)
//   • 在收件箱打开 → setActive(id, navTarget) + 导航到 /（豁免 active-reset）
//
// 和正文并排、不带遮罩；父容器横向放不下、或父容器是纵向排布时浮在右侧上面。
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { useEffect, useId, useLayoutEffect, useState, type RefObject } from 'react'

import { openExternalUrl } from '@shared/ipc/client'
import { useActiveEmail } from '@shared/state/active-email'
import { actionTypeLabel, categoryLabel, reportPriorityLabel } from '@shared/lib/ai_labels'
import { useExitAnimation } from '@shared/hooks/useExitAnimation'
import { useFocusTrap } from '@shared/hooks/useFocusTrap'
import { ExternalLink, Sparkles, X } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { StatusText } from '@shared/components/ui/StatusText'
import { cn } from '@shared/lib/cn'
import { useToastInset } from '@shared/state/toast-inset'
import { BLOCK_TITLE } from './blocks/reportRow'
import { priorityTone } from './lib'
import type { ReportEmailItemForPanel } from './lib'
import { reportFullTime, reportTimeText } from './reportName'

const PANEL_WIDTH = 360
/** 并排时正文至少要留的宽度。 */
const MIN_READING_WIDTH = 560

function usePanelPlacement(
  panelRef: RefObject<HTMLElement | null>,
  open: boolean
): { floating: boolean; inset: number } {
  const [placement, setPlacement] = useState({ floating: false, inset: PANEL_WIDTH })
  useLayoutEffect(() => {
    const parent = panelRef.current?.parentElement
    if (!open || !parent) return
    const measure = (): void => {
      const { width, right } = parent.getBoundingClientRect()
      const floating =
        getComputedStyle(parent).flexDirection === 'column' ||
        (width > 0 && width < PANEL_WIDTH + MIN_READING_WIDTH)
      const inset = Math.max(0, window.innerWidth - right) + PANEL_WIDTH
      setPlacement((cur) =>
        cur.floating === floating && cur.inset === inset ? cur : { floating, inset }
      )
    }
    measure()
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(measure)
    observer.observe(parent)
    return () => observer.disconnect()
  }, [panelRef, open])
  return placement
}

export function EmailSourcePanel({
  email,
  onClose
}: {
  email: ReportEmailItemForPanel | null
  onClose: () => void
}): React.ReactElement | null {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const setActive = useActiveEmail((s) => s.setActive)

  // open 由 email!==null 驱动；退场期间 email→null，须保留最后一份非空 email 渲染。
  const open = email !== null
  const { shouldRender, scopeRef } = useExitAnimation<HTMLDivElement>(open, {
    backdrop: false,
    from: { autoAlpha: 0, x: 24 },
    to: { x: 0 }
  })
  // 只用它的「打开时焦点进来、关闭后还回去」；不是模态，Tab 不圈在里面。
  useFocusTrap({ open, containerRef: scopeRef })
  const titleId = useId()
  const [shown, setShown] = useState<ReportEmailItemForPanel | null>(email)
  if (email && email !== shown) setShown(email)
  const { floating, inset } = usePanelPlacement(scopeRef, open && shouldRender)
  useToastInset(open ? inset : null)
  // 焦点在面板里、正文或清单上时 Esc 都能关掉它；菜单、弹窗自己接走的 Esc 不算。
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
      event.preventDefault()
      onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open, onClose])

  if (!shouldRender || !shown) return null

  const tone = priorityTone(shown.priority)
  const notionUrl = shown.source?.notion_url || null

  const openInbox = (): void => {
    setActive(shown.internal_id, { navTarget: true })
    void navigate({ to: '/' })
    onClose()
  }

  return (
    <div
      ref={scopeRef}
      role="dialog"
      aria-labelledby={titleId}
      // 点面板里的文字时焦点留在面板上；掉到页面上的话读屏会丢掉位置。
      tabIndex={-1}
      data-floating={floating || undefined}
      className={cn(
        'flex max-w-full shrink-0 flex-col overflow-hidden border-l border-[var(--hairline)] outline-none',
        floating && 'absolute inset-y-0 right-0 z-30 bg-ink-1 [box-shadow:var(--pop-shadow)]'
      )}
      style={{ width: PANEL_WIDTH }}
    >
      <header className="flex h-11 shrink-0 items-center gap-2 pl-4 pr-3">
        <h2 id={titleId} className="min-w-0 flex-1 truncate text-body font-semibold text-ink-fg">
          {t('agents.source.title')}
        </h2>
        <HoverTip asChild text={t('agents.source.close')} side="bottom">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={onClose}
            aria-label={t('agents.source.close')}
          >
            <X aria-hidden />
          </Button>
        </HoverTip>
      </header>

      <div className="scrollbar-thin flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto px-4 py-2">
        <div>
          <h3 className="break-words text-lead font-semibold text-ink-fg">
            {shown.subject || t('agents.source.noSubject')}
          </h3>
          <div className="mt-1 flex flex-wrap items-baseline gap-x-2 text-aux text-ink-fg-2">
            <span className="text-ink-fg-1">{shown.sender_name}</span>
            {shown.sender_addr && <span className="break-all">{shown.sender_addr}</span>}
            {shown.time && (
              <HoverTip asChild text={reportFullTime(shown.time, i18n.language)}>
                <span className="tabular-nums">{reportTimeText(shown.time, t)}</span>
              </HoverTip>
            )}
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <div className={cn(BLOCK_TITLE, 'flex items-center gap-1.5')}>
            <Sparkles size={13} aria-hidden />
            {t('agents.source.aiFields')}
          </div>
          {shown.ai_summary && (
            <p className="break-words text-body leading-6 text-ink-fg-1">{shown.ai_summary}</p>
          )}
          <div className="flex flex-wrap items-center gap-x-2.5 text-aux text-ink-fg-2">
            {shown.priority && (
              <StatusText
                tone={tone === 'critical' ? 'crit' : tone === 'warn' ? 'impt' : 'neutral'}
                icon={null}
              >
                {reportPriorityLabel(shown.priority, t)}
              </StatusText>
            )}
            {shown.category && <span>{categoryLabel(shown.category, t)}</span>}
            {shown.ai_action && <span>{actionTypeLabel(shown.ai_action, t)}</span>}
          </div>
        </div>
      </div>

      <footer className="flex shrink-0 flex-wrap justify-end gap-2 border-t border-[var(--hairline)] px-4 py-3">
        {notionUrl && (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => openExternalUrl(notionUrl)}
          >
            <ExternalLink aria-hidden />
            {t('agents.source.openNotion')}
          </Button>
        )}
        <Button type="button" size="sm" onClick={openInbox}>
          {t('agents.source.openInbox')}
        </Button>
      </footer>
    </div>
  )
}
