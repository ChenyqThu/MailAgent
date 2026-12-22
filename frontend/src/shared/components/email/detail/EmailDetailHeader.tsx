// Email detail header presentation components extracted from EmailDetail:
// EmailDetailSubjectBar (sticky subject + translation error) and
// EmailDetailMetaGrid (From/To/Cc/Date + WP4 contact chips + collapsible props).

import { useId, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useNavigate } from '@tanstack/react-router'

import { CopyDetailsButton } from '@shared/components/feedback/QueryErrorState'
import {
  CircleAlert,
  ExternalLinkIcon,
  RotateCcwIcon,
  TriangleAlert,
  X
} from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { Avatar } from '@shared/components/ui/Avatar'
import { CollapseChevron, CollapsibleRegion } from '@shared/components/ui/collapsible'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { formatDate, formatRelativeTime } from '@shared/format'
import { cn } from '@shared/lib/cn'
import { describeError } from '@shared/lib/describeError'
import { parseAddressList, parseSender } from '@shared/lib/mail_parse'
import type { EmailDetail } from '@shared/api/types'
import type { ContactChipDto } from '@shared/api/types/contact'

import { PersonChip } from '../../contacts/PersonChip'
import { useContactNavigation } from '../../contacts/navigation'

/** 行高 24px，与 Chip 同高：标签、姓名、地址在一行里对得上。标签列按「邮件 ID（Message-ID）」
 *  折成两行时的宽度定，展开「更多属性」前后值列不动。 */
const META_GRID = 'grid grid-cols-[88px_minmax(0,1fr)] gap-x-3 gap-y-1 text-aux leading-6'

/** 「展开 / 收起 / 更多属性」这类文字按钮。 */
const TEXT_BUTTON = cn(
  'rounded-[var(--r-small)] text-aux text-ink-fg-2 hover:text-ink-fg',
  'transition-colors duration-fast',
  'focus:outline-none focus-visible:ring-2 focus-visible:ring-coral/70'
)

function MetaRow({ label, value }: { label: string; value: React.ReactNode }): React.ReactElement {
  return (
    <>
      {/* 折到第二行的全角括号收掉左边半格，和第一行左对齐。 */}
      <span className="text-ink-fg-2 [text-spacing-trim:trim-start]">{label}</span>
      <span className="min-w-0 break-words text-ink-fg-1">{value}</span>
    </>
  )
}

function ExpandableValue({ text, max = 100 }: { text: string; max?: number }): React.ReactElement {
  const { t } = useTranslation()
  const [shown, setShown] = useState(false)
  if (text.length <= max) return <span className="text-ink-fg-1">{text}</span>
  return (
    <span className="text-ink-fg-1">
      {shown ? text : text.slice(0, max).trimEnd() + '… '}
      <button
        type="button"
        onClick={() => setShown((v) => !v)}
        className={cn(TEXT_BUTTON, 'ml-1 align-baseline')}
      >
        {shown ? t('emailDetail.less') : t('emailDetail.more')}
      </button>
    </span>
  )
}

/** 收件人折叠上限（>12 折叠为前 12 + 「+n」展开钮，复用 emailDetail.more/less 词）。 */
const RECIPIENT_FOLD_LIMIT = 12

function chipContactOf(
  resolved: Record<string, ContactChipDto | null> | undefined,
  addr: string
): React.ComponentProps<typeof PersonChip>['contact'] {
  const hit = resolved?.[addr.trim().toLowerCase()]
  if (!hit) return null
  return {
    id: hit.id,
    displayName: hit.display_name,
    formalName: hit.formal_name,
    primaryEmail: hit.primary_email,
    kind: hit.kind
  }
}

/** PersonChip + 默认跳转接线（人物页 store intent + navigate('/contacts')）。
 *  🔴 useNavigate 依赖 router context，故收在这个**仅 chips 激活时才挂载**的
 *  包装组件里，不进 EmailDetail / EmailDetailMetaGrid 顶层 hooks（既有单测在无
 *  RouterProvider 下渲染 EmailDetail，顶层 useNavigate 会炸）。 */
function NavPersonChip({
  contact,
  addr,
  big
}: {
  contact: ReturnType<typeof chipContactOf>
  addr: string
  big?: boolean
}): React.ReactElement {
  const navigate = useNavigate()
  const openContact = useContactNavigation((state) => state.open)
  return (
    <PersonChip
      contact={contact}
      addr={addr}
      big={big}
      onOpen={(id) => {
        openContact(id)
        void navigate({ to: '/contacts' })
      }}
    />
  )
}

function RecipientChipsValue({
  entries,
  resolved
}: {
  entries: ReadonlyArray<{ name: string; email: string }>
  resolved: Record<string, ContactChipDto | null> | undefined
}): React.ReactElement {
  const { t } = useTranslation()
  const [expanded, setExpanded] = useState(false)
  const shown = expanded ? entries : entries.slice(0, RECIPIENT_FOLD_LIMIT)
  const hiddenCount = entries.length - RECIPIENT_FOLD_LIMIT
  return (
    <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
      {shown.map((entry) => (
        <NavPersonChip
          key={entry.email.toLowerCase()}
          contact={chipContactOf(resolved, entry.email)}
          addr={entry.email}
        />
      ))}
      {hiddenCount > 0 && (
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          className={cn(TEXT_BUTTON, 'h-6')}
        >
          {expanded ? t('emailDetail.less') : `+${hiddenCount} ${t('emailDetail.more')}`}
        </button>
      )}
    </span>
  )
}

function TranslationErrorBanner({
  error,
  onRetry,
  onDismiss
}: {
  error: { code: string; message: string }
  onRetry(): void
  onDismiss(): void
}): React.ReactElement {
  const { t } = useTranslation()
  const described = describeError(error, t, {
    codeText: { E_UPSTREAM: t('translate.upstreamFailed') }
  })
  const errorCode = error.code
  const isNoKey = errorCode === 'E_NO_LLM_KEY'
  const isNoBody = errorCode === 'E_NO_BODY'
  const isCacheWriteFailed = errorCode === 'E_CACHE_WRITE_FAILED'
  // 译文已经显示着，只是没存下来：这是提醒，不是失败。
  const Icon = isCacheWriteFailed ? TriangleAlert : CircleAlert
  return (
    <div className="mt-2 flex flex-wrap items-center gap-x-1 gap-y-1 text-aux text-ink-fg-1">
      <Icon
        size={14}
        strokeWidth={2}
        aria-hidden
        className={cn('shrink-0', isCacheWriteFailed ? 'text-warn' : 'text-fail')}
      />
      <span className="ml-0.5 mr-2 min-w-0">
        {isNoKey
          ? t('translate.noKey')
          : isNoBody
            ? t('translate.noBody')
            : isCacheWriteFailed
              ? t('translate.cacheWriteFailed')
              : t('translate.failedReason', { reason: described.message })}
      </span>
      <CopyDetailsButton details={described.details} />
      {!isNoKey && !isNoBody && (
        <Button type="button" variant="ghost" size="sm" onClick={onRetry}>
          <RotateCcwIcon />
          {t('translate.retry')}
        </Button>
      )}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={onDismiss}
        aria-label={t('common.close')}
        className="w-7 px-0"
      >
        <X strokeWidth={2} />
      </Button>
    </div>
  )
}

/** 主题放不下一行时，往下滚就收成一行，回到顶部再展开。
 *
 *  收起时少掉的高度补成下外边距，正文位置和滚动范围都不变，所以收起不会反过来触发滚动。滚过这段
 *  高度才收（早收会在主题下面留一条空白），滚回顶部才展开，停在中间不会来回切换。 */
function useCollapsingSubject(subject: string): {
  barRef: React.RefObject<HTMLDivElement | null>
  subjectRef: React.RefObject<HTMLDivElement | null>
  collapsed: boolean
} {
  const barRef = useRef<HTMLDivElement>(null)
  const subjectRef = useRef<HTMLDivElement>(null)
  const [collapsed, setCollapsed] = useState(false)

  useLayoutEffect(() => {
    const bar = barRef.current
    // 父元素就是滚动容器。不从外面传它的 ref：子组件的 layout effect 先跑，那时父元素的 ref 还没挂上。
    const scroller = bar?.parentElement
    const text = subjectRef.current
    if (!scroller || !bar || !text) return
    let extra = 0
    let on = false
    const apply = (next: boolean): void => {
      on = next
      bar.toggleAttribute('data-collapsed', next)
      bar.style.marginBottom = next ? `${extra}px` : ''
      setCollapsed(next)
    }
    const update = (): void => {
      const top = scroller.scrollTop
      const next = extra > 0 && (on ? top > 0 : top >= extra)
      if (next !== on) apply(next)
    }
    const measure = (): void => {
      // 收起时量不到完整高度，先放开再量；同一帧内完成，不会画出来。
      bar.removeAttribute('data-collapsed')
      const line = parseFloat(getComputedStyle(text).lineHeight)
      const rest = text.getBoundingClientRect().height - line
      extra = rest > line / 2 ? rest : 0
      apply(on && extra > 0)
      update()
    }
    measure()
    scroller.addEventListener('scroll', update, { passive: true })
    let width = scroller.clientWidth
    const observer = new ResizeObserver(() => {
      if (scroller.clientWidth === width) return
      width = scroller.clientWidth
      measure()
    })
    observer.observe(scroller)
    return () => {
      scroller.removeEventListener('scroll', update)
      observer.disconnect()
    }
  }, [subject])

  return { barRef, subjectRef, collapsed }
}

interface EmailDetailSubjectBarProps {
  subject: string | null | undefined
  langIsEn: boolean
  translateError: { code: string; message: string } | null
  onRetryTranslate: () => void
  onDismissTranslateError: () => void
}

/** Sticky subject strip + translation error banner. 必须是滚动容器的直接子元素。 */
export function EmailDetailSubjectBar({
  subject,
  langIsEn,
  translateError,
  onRetryTranslate,
  onDismissTranslateError
}: EmailDetailSubjectBarProps): React.ReactElement {
  const { t } = useTranslation()
  const text = subject || t('emailRow.noSubject')
  const { barRef, subjectRef, collapsed } = useCollapsingSubject(text)
  return (
    <div
      ref={barRef}
      className="group/subject sticky top-0 z-10 border-b bg-ink-1 px-6 pb-2.5 pt-3 [border-color:var(--hairline)]"
    >
      <div
        ref={subjectRef}
        className="text-balance break-words text-subj font-semibold leading-snug tracking-tight text-ink-fg group-data-[collapsed]/subject:flex group-data-[collapsed]/subject:items-center"
      >
        <HoverTip asChild multiline side="bottom" text={collapsed ? text : ''}>
          <h1 className="inline group-data-[collapsed]/subject:block group-data-[collapsed]/subject:min-w-0 group-data-[collapsed]/subject:truncate">
            {text}
          </h1>
        </HoverTip>
        {langIsEn && <span className="lang-pip ml-2 inline-block shrink-0 align-[3px]">EN</span>}
      </div>

      {translateError && (
        <TranslationErrorBanner
          error={translateError}
          onRetry={onRetryTranslate}
          onDismiss={onDismissTranslateError}
        />
      )}
    </div>
  )
}

interface EmailDetailMetaGridProps {
  email: EmailDetail
  contactsEnabled: boolean
  resolvedContacts: Record<string, ContactChipDto | null> | undefined
}

/** From / To / Cc / Date metadata grid + collapsible technical properties. */
export function EmailDetailMetaGrid({
  email,
  contactsEnabled,
  resolvedContacts
}: EmailDetailMetaGridProps): React.ReactElement {
  const { t } = useTranslation()
  const [propsExpanded, setPropsExpanded] = useState(false)
  const morePropsId = useId()

  const fromParsed = parseSender(email.sender)
  const fromName = email.sender_name || fromParsed.name
  const fromAddr = fromParsed.email || email.sender
  const chipsActive = contactsEnabled && resolvedContacts !== undefined
  const toEntries = chipsActive ? parseAddressList(email.to_addr) : []
  const ccEntries = chipsActive ? parseAddressList(email.cc_addr ?? null) : []
  const fromChip = chipsActive ? chipContactOf(resolvedContacts, fromAddr) : null

  const morePropsRows: { label: string; value: React.ReactNode }[] = [
    ...(email.mailbox
      ? [
          {
            label: t('emailDetail.props.mailbox'),
            value: email.mailbox
          }
        ]
      : []),
    {
      label: t('emailDetail.props.internalId'),
      value: <span className="font-mono">{email.internal_id}</span>
    },
    ...(email.message_id
      ? [
          {
            label: t('emailDetail.props.messageId'),
            value: <span className="break-all font-mono">{email.message_id}</span>
          }
        ]
      : []),
    ...(email.notion_url
      ? [
          {
            label: t('emailDetail.props.notionUrl'),
            value: (
              <a
                href={email.notion_url}
                target="_blank"
                rel="noopener noreferrer"
                className="break-all underline decoration-ink-fg-3/60 underline-offset-2 transition-colors duration-fast hover:text-ink-fg hover:decoration-current"
              >
                {email.notion_url}
                <ExternalLinkIcon size={12} className="ml-1 inline-block align-[-1px]" />
              </a>
            )
          }
        ]
      : [])
  ]

  return (
    <>
      <dl className={META_GRID}>
        <MetaRow
          label={t('emailDetail.meta.from')}
          value={
            chipsActive && fromChip !== null ? (
              <span className="flex flex-wrap items-center gap-x-2">
                <NavPersonChip big contact={fromChip} addr={fromAddr} />
                <span className="min-w-0 text-ink-fg-2 [overflow-wrap:anywhere]">{fromAddr}</span>
              </span>
            ) : chipsActive && fromAddr.includes('@') ? (
              <span className="flex flex-wrap items-center gap-x-2">
                {fromName && (
                  <span className="inline-flex min-w-0 items-center gap-1.5 font-medium text-ink-fg">
                    <Avatar name={fromName} id={fromAddr} size={18} />
                    {fromName}
                  </span>
                )}
                <PersonChip contact={null} addr={fromAddr} />
              </span>
            ) : (
              <>
                {fromName && <span className="font-medium text-ink-fg">{fromName}</span>}
                {fromName && fromAddr && <span className="text-ink-fg-2"> · </span>}
                <span className="text-ink-fg-2">{fromAddr}</span>
              </>
            )
          }
        />
        <MetaRow
          label={t('emailDetail.meta.to')}
          value={
            chipsActive && toEntries.length > 0 ? (
              <RecipientChipsValue
                key={`to-${email.internal_id}`}
                entries={toEntries}
                resolved={resolvedContacts}
              />
            ) : email.to_addr && email.to_addr.length > 0 ? (
              <ExpandableValue text={email.to_addr} />
            ) : (
              <span className="text-ink-fg-3">—</span>
            )
          }
        />
        {email.cc_addr && email.cc_addr.length > 0 && (
          <MetaRow
            label={t('emailDetail.meta.cc')}
            value={
              chipsActive && ccEntries.length > 0 ? (
                <RecipientChipsValue
                  key={`cc-${email.internal_id}`}
                  entries={ccEntries}
                  resolved={resolvedContacts}
                />
              ) : (
                <ExpandableValue text={email.cc_addr} />
              )
            }
          />
        )}
        <MetaRow
          label={t('emailDetail.meta.date')}
          value={
            <span className="flex items-center gap-x-3 whitespace-nowrap">
              <span className="min-w-0 truncate tabular-nums">
                {email.date_received ? (
                  <>
                    {formatDate(email.date_received)}
                    <span className="text-ink-fg-2">
                      {' '}
                      · {formatRelativeTime(email.date_received)}
                    </span>
                  </>
                ) : (
                  <span className="text-ink-fg-3">—</span>
                )}
              </span>
              <button
                type="button"
                onClick={() => setPropsExpanded((v) => !v)}
                className={cn(TEXT_BUTTON, 'inline-flex h-6 shrink-0 items-center gap-1')}
                aria-expanded={propsExpanded}
                aria-controls={morePropsId}
              >
                <CollapseChevron expanded={propsExpanded} />
                {propsExpanded
                  ? t('emailDetail.fewerProps')
                  : t('emailDetail.moreProps', { n: morePropsRows.length })}
              </button>
            </span>
          }
        />
      </dl>

      <CollapsibleRegion expanded={propsExpanded} id={morePropsId}>
        <dl className={cn(META_GRID, 'mt-1')}>
          {morePropsRows.map((row) => (
            <MetaRow key={row.label} label={row.label} value={row.value} />
          ))}
        </dl>
      </CollapsibleRegion>
    </>
  )
}
