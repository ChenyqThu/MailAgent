// 今日页的侧边：在这里看信、看 Teams 消息，不离开今日页。够宽时和列表并排，不够宽时盖在右侧，
// 左边留一条能点回列表。两种摆法是同一棵元素树，改窗口宽度不会重新打开这封信。

import { useEffect, useState, type RefObject } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { useTranslation } from 'react-i18next'

import { hasLiveComposer } from '@shared/components/email/compose/reopenCompose'
import { EmailDetail } from '@shared/components/email/EmailDetail'
import type { EmailDetailEmbed } from '@shared/components/email/detail/embed'
import { ChevronDownIcon, ChevronUpIcon, ExternalLinkIcon, X } from '@shared/components/icons'
import { TeamsConversationView } from '@shared/components/teams/TeamsConversationView'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { useReducedMotion } from '@shared/hooks/useReducedMotion'
import { isInsideOverlay } from '@shared/hooks/useShortcut'
import type { ShortcutId } from '@shared/keymap'
import { cn } from '@shared/lib/cn'
import { SPRING_PANEL } from '@shared/lib/motion-tokens'
import { closeCompose, useComposeStore } from '@shared/state/compose'
import { useShowSideEmail } from '@shared/state/side-email'
import { useToastInset } from '@shared/state/toast-inset'

import type { TodayReaderController } from './useTodayReader'

/** 内容区不到这么宽就不并排：列表和信都会挤得没法看。 */
const SPLIT_MIN = 1040
/** 并排时至少给列表留这么宽。 */
const LIST_MIN = 560
/** 盖着时左边留出的一条。 */
const LIST_STRIP = 72

function readerWidth(available: number | null): { width: number; overlay: boolean } {
  if (available === null) return { width: 640, overlay: false }
  return available >= SPLIT_MIN
    ? { width: Math.min(760, available - LIST_MIN), overlay: false }
    : { width: Math.min(640, available - LIST_STRIP), overlay: true }
}

function HeaderButton({
  icon,
  label,
  blocked,
  shortcut,
  onClick
}: {
  icon: React.ReactNode
  label: string
  /** 点不了的原因。 */
  blocked?: string
  shortcut?: ShortcutId
  onClick(): void
}): React.ReactElement {
  const name = blocked === undefined ? label : `${label} · ${blocked}`
  return (
    <HoverTip
      asChild
      text={name}
      side="bottom"
      shortcut={blocked === undefined ? shortcut : undefined}
    >
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={name}
        // 不用 disabled：连点到头时焦点会掉。
        aria-disabled={blocked === undefined ? undefined : true}
        onClick={blocked === undefined ? onClick : undefined}
        className={cn(blocked !== undefined && 'cursor-default opacity-50')}
      >
        {icon}
      </Button>
    </HoverTip>
  )
}

/** Esc 逐层退：菜单、弹窗和回复面板先收，输入框先失焦，最后才关侧边。 */
function useReaderEscape(
  pageRef: RefObject<HTMLElement | null>,
  { item, mailId, close }: TodayReaderController
): void {
  useEffect(() => {
    if (item === null) return
    const onKeyDown = (evt: KeyboardEvent): void => {
      if (evt.key !== 'Escape' || evt.defaultPrevented || evt.isComposing) return
      const { target } = evt
      if (isInsideOverlay(target) || !(target instanceof HTMLElement)) return
      if (target !== document.body && !pageRef.current?.contains(target)) return
      const { open, internalId } = useComposeStore.getState()
      if (open && internalId === mailId) return
      if (target.matches('input, textarea, select') || target.isContentEditable) {
        target.blur()
        return
      }
      close()
    }
    // 弹出层和快捷键都听 document，听 window 才能等它们先处理完。
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [item, mailId, close, pageRef])
}

/** 换到别的信、换到 Teams 或离开今日页以后，没有面板接手的回复要关掉，否则别处以为还在写。 */
function useReleaseCompose(mailId: number | null): void {
  useEffect(() => {
    if (mailId === null) return
    return () =>
      queueMicrotask(() => {
        const { open, internalId, mode } = useComposeStore.getState()
        if (open && internalId === mailId && !hasLiveComposer({ mode, internalId })) closeCompose()
      })
  }, [mailId])
}

function ReaderPane({
  width,
  overlay,
  label,
  children
}: {
  width: number
  overlay: boolean
  label: string
  children: React.ReactNode
}): React.ReactElement {
  const reduceMotion = useReducedMotion()
  const [settled, setSettled] = useState(false)
  const slide = reduceMotion ? { duration: 0 } : SPRING_PANEL
  return (
    <motion.aside
      data-testid="today-reader"
      data-overlay={overlay}
      aria-label={label}
      initial={reduceMotion ? false : { width: 0 }}
      animate={{ width }}
      exit={{ width: 0, transition: slide }}
      // 打开以后宽度只随窗口变，要跟手，不做弹簧。
      transition={settled ? { duration: 0 } : slide}
      onAnimationComplete={() => setSettled(true)}
      className={cn(
        'z-20 h-full shrink-0 overflow-hidden',
        overlay ? 'absolute inset-y-0 right-0 [box-shadow:var(--pop-shadow)]' : 'relative'
      )}
    >
      <div
        style={{ width }}
        className="flex h-full flex-col border-l border-[var(--hairline)] bg-ink-1"
      >
        {children}
      </div>
    </motion.aside>
  )
}

export function TodayReader({
  pageRef,
  pageWidth,
  reader,
  embed,
  onDismiss,
  onOpenInMail,
  onOpenTeamsPage
}: {
  /** 今日页的内容区：判断 Esc 是不是按在这一页里。 */
  pageRef: RefObject<HTMLElement | null>
  /** 内容区现在的宽度，还没量到是 null。 */
  pageWidth: number | null
  reader: TodayReaderController
  embed: Omit<EmailDetailEmbed, 'replyRequest' | 'onClose'>
  /** 整条线程无需回复。 */
  onDismiss(): void
  onOpenInMail(internalId: number): void
  onOpenTeamsPage(conversationId: string, messageId: number | null): void
}): React.ReactElement {
  const { t } = useTranslation()
  const { item, mailId, prev, next, open, close } = reader
  const { width, overlay } = readerWidth(pageWidth)
  useToastInset(item === null ? null : width)
  useShowSideEmail(mailId)
  useReaderEscape(pageRef, reader)
  useReleaseCompose(mailId)

  return (
    <>
      {item !== null && overlay && (
        <div
          data-testid="today-reader-backdrop"
          aria-hidden
          onClick={close}
          className="absolute inset-0 z-10 cursor-pointer"
        />
      )}
      <AnimatePresence>
        {item !== null && (
          <ReaderPane
            key="reader"
            width={width}
            overlay={overlay}
            label={t(mailId === null ? 'teams.drawer.evidenceTitle' : 'today.reader.label')}
          >
            <header className="flex h-12 shrink-0 items-center gap-0.5 border-b border-[var(--hairline)] px-2">
              <HeaderButton
                icon={<ChevronUpIcon active={false} />}
                label={t('today.reader.prev')}
                shortcut="todayNavUp"
                blocked={prev === null ? t('today.reader.first') : undefined}
                onClick={() => prev !== null && open(prev)}
              />
              <HeaderButton
                icon={<ChevronDownIcon active={false} />}
                label={t('today.reader.next')}
                shortcut="todayNavDown"
                blocked={next === null ? t('today.reader.last') : undefined}
                onClick={() => next !== null && open(next)}
              />
              <span className="flex-1" />
              {mailId !== null && (
                <>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={onDismiss}
                    className="font-normal text-ink-fg-2"
                  >
                    {t('today.replyDismissOne')}
                  </Button>
                  <HeaderButton
                    icon={<ExternalLinkIcon active={false} />}
                    label={t('today.reader.openInMail')}
                    onClick={() => onOpenInMail(mailId)}
                  />
                </>
              )}
              <HeaderButton icon={<X />} label={t('common.close')} onClick={close} />
            </header>
            {reader.handedOff ? null : item.link.kind === 'mail' ? (
              <EmailDetail
                internalId={item.link.internalId}
                embed={{ ...embed, replyRequest: reader.replyRequest, onClose: close }}
              />
            ) : (
              <div className="flex min-h-0 flex-1 flex-col overflow-y-auto scrollbar-thin">
                <TeamsConversationView
                  key={item.id}
                  host="drawer"
                  conversationId={item.link.conversationId}
                  focusMessageId={item.link.messageId}
                  focusThreadRootId={item.link.threadRootId}
                  onOpenInTab={(conversationId, messageId) =>
                    onOpenTeamsPage(conversationId, messageId ?? null)
                  }
                />
              </div>
            )}
          </ReaderPane>
        )}
      </AnimatePresence>
    </>
  )
}
