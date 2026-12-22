// Compose pure presentation headers extracted from ComposePanel:
// ComposeActionHeader (Outlook-style top action toolbar) and
// ComposeHeaderFields (From / To / Cc / Bcc / Subject + Importance).

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useRouter } from '@tanstack/react-router'

import { cn } from '@shared/lib/cn'
import { UNDO_WINDOW_MS } from '@shared/lib/deferredCommit'
import { shortcutDisplay } from '@shared/lib/formatShortcut'
import { SETTINGS_ANCHORS } from '@shared/lib/settingsTabs'
import { scrollToAnchorWhenReady } from '@shared/components/settings/aiTabAnchors'
import {
  ChevronDown,
  CircleAlert,
  FileDownIcon,
  Flag,
  Loader2,
  PaperclipIcon,
  PencilIcon,
  RefreshCwIcon,
  SendIcon,
  SparklesIcon,
  Trash2Icon,
  TriangleAlert,
  X
} from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { OverflowMenu } from '@shared/components/ui/OverflowMenu'
import { Popmenu, type PopmenuItem } from '@shared/components/ui/Popmenu'
import type { ComposeImportance, ComposeMode, ComposeRewriteInstruction } from '@shared/api/types'

import { isOverlayMode, type ComposeTabDraftMode } from './composeTabDraft'
import { RecipientField } from './RecipientField'
import { SenderChip } from './SenderChip'
import type { RecipientKey } from './useRecipientUndo'

const IMPORTANCE_OPTS: ReadonlyArray<{ value: ComposeImportance; key: string }> = [
  { value: 'high', key: 'compose.importanceHigh' },
  { value: 'normal', key: 'compose.importanceNormal' },
  { value: 'low', key: 'compose.importanceLow' }
]

/** 操作条上的按钮：图标 14px，紧一档，窄窗口里多放得下一个。不能点时只变淡，仍能聚焦、看得到原因。 */
const BAR_BUTTON =
  'gap-1.5 px-2.5 aria-disabled:cursor-not-allowed aria-disabled:opacity-50 [&_svg]:size-3.5'

/** 字段行右端的小按钮：和 24px 高的收件人对齐。 */
const FIELD_BUTTON = 'h-6 gap-1 px-1.5 text-aux text-ink-fg-2 [&_svg]:size-3'

/** 重要性下拉 — 主题行右侧 (Outlook 同位)。只有「高」的旗标是黄的。 */
function ImportanceSelect({
  value,
  onChange
}: {
  value: ComposeImportance
  onChange: (v: ComposeImportance) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const current = t(
    IMPORTANCE_OPTS.find((o) => o.value === value)?.key ?? 'compose.importanceNormal'
  )
  return (
    <div className="relative">
      <HoverTip asChild text={t('compose.importance')} portal>
        <Button
          ref={triggerRef}
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => setOpen((v) => !v)}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={`${t('compose.importance')}: ${current}`}
          className={cn(FIELD_BUTTON, '-mr-1.5 font-normal')}
        >
          <Flag aria-hidden className={cn(value === 'high' && 'fill-current text-warn')} />
          {current}
          <ChevronDown aria-hidden />
        </Button>
      </HoverTip>
      <Popmenu
        open={open}
        onClose={() => setOpen(false)}
        ariaLabel={t('compose.importance')}
        triggerRef={triggerRef}
        width={160}
        items={IMPORTANCE_OPTS.map((o) => ({
          kind: 'radio' as const,
          id: o.value,
          label: t(o.key),
          checked: o.value === value,
          closeOnSelect: true,
          onSelect: () => onChange(o.value)
        }))}
      />
    </div>
  )
}

const MODE_LABELS = {
  reply: 'compose.modeReply',
  'reply-all': 'compose.modeReplyAll',
  forward: 'compose.modeForward'
} as const satisfies Record<ComposeMode, string>

/** 现在是哪种回复方式，点开可以换。编辑草稿时只显示名称，写新邮件时浮窗标题已经写了。 */
function ModeLabel({
  mode,
  disabled,
  onSwitch
}: {
  mode: ComposeTabDraftMode
  disabled: boolean
  onSwitch: (next: ComposeMode) => void
}): React.ReactElement | null {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  if (mode === 'new') return null
  if (!isOverlayMode(mode)) {
    return (
      <span className="shrink-0 text-aux font-medium text-ink-fg">
        {t('compose.modeDraftEdit')}
      </span>
    )
  }
  return (
    <div className="relative shrink-0">
      <Button
        ref={triggerRef}
        type="button"
        variant="ghost"
        size="sm"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${t('compose.modeSwitch')}: ${t(MODE_LABELS[mode])}`}
        className="gap-1 px-2 text-aux text-ink-fg [&_svg]:size-3"
      >
        {t(MODE_LABELS[mode])}
        <ChevronDown aria-hidden />
      </Button>
      <Popmenu
        open={open}
        onClose={() => setOpen(false)}
        ariaLabel={t('compose.modeSwitch')}
        triggerRef={triggerRef}
        width={160}
        items={(Object.keys(MODE_LABELS) as ComposeMode[]).map((next) => ({
          kind: 'radio' as const,
          id: next,
          label: t(MODE_LABELS[next]),
          checked: next === mode,
          closeOnSelect: true,
          onSelect: () => onSwitch(next)
        }))}
      />
    </div>
  )
}

const REWRITE_OPTS: ReadonlyArray<ComposeRewriteInstruction> = [
  'polish',
  'shorten',
  'formal',
  'translate'
]

/** AI 菜单：重新起草回复（回复时才有）和改写。改写选中了文字只改选中的部分，没选中就改整封正文。 */
function AiMenu({
  busy,
  onRedraft,
  redrafting,
  onRewrite,
  rewriting,
  rewriteTarget,
  rewriteBlocked
}: {
  busy: boolean
  onRedraft?: () => void
  redrafting: boolean
  onRewrite?: (instruction: ComposeRewriteInstruction) => void
  rewriting: boolean
  rewriteTarget: 'selection' | 'whole'
  /** 现在不能改写的原因；能改时为 null。 */
  rewriteBlocked: string | null
}): React.ReactElement {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const working = redrafting || rewriting
  // 菜单里没有一项能用（远程 web 版写新邮件或转发）：按钮不打开，悬停说明原因。
  const blocked = onRedraft === undefined ? rewriteBlocked : null
  const name = onRedraft ? t('compose.aiMenuAria') : t('compose.aiRewrite.menu')
  const items: PopmenuItem[] = []
  if (onRedraft) {
    items.push({
      kind: 'action',
      id: 'redraft',
      label: t('compose.aiRedraftItem'),
      description: t('compose.aiRedraftHint'),
      icon: <RefreshCwIcon size={16} />,
      onSelect: onRedraft
    })
  }
  if (onRewrite) {
    if (onRedraft) items.push({ kind: 'separator', id: 'sep' })
    items.push({
      kind: 'label',
      id: 'scope',
      label: t(
        rewriteTarget === 'selection'
          ? 'compose.aiRewrite.scopeSelection'
          : 'compose.aiRewrite.scopeWhole'
      )
    })
    for (const instruction of REWRITE_OPTS) {
      items.push({
        kind: 'action',
        id: instruction,
        label: t(`compose.aiRewrite.${instruction}`),
        disabled: rewriteBlocked !== null,
        onSelect: () => onRewrite(instruction)
      })
    }
    if (rewriteBlocked !== null) {
      items.push({
        kind: 'custom',
        id: 'blocked',
        content: <p className="text-aux leading-snug text-muted-foreground">{rewriteBlocked}</p>
      })
    }
  }
  return (
    <div className="relative shrink-0">
      <HoverTip
        text={blocked ?? (onRedraft ? t('compose.aiMenuAria') : t('compose.aiRewrite.menuHint'))}
        side="bottom"
        portal
      >
        <Button
          ref={triggerRef}
          type="button"
          variant="ghost"
          onClick={() => {
            if (blocked === null) setOpen((v) => !v)
          }}
          disabled={busy || working}
          aria-disabled={blocked !== null || undefined}
          aria-description={blocked ?? undefined}
          aria-busy={working || undefined}
          aria-haspopup="menu"
          aria-expanded={open}
          aria-label={name}
          className={BAR_BUTTON}
        >
          {working ? <Loader2 className="animate-spin" aria-hidden /> : <SparklesIcon />}
          {redrafting
            ? t('compose.aiRedrafting')
            : rewriting
              ? t('compose.aiRewrite.working')
              : t('compose.aiMenu')}
          <ChevronDown aria-hidden />
        </Button>
      </HoverTip>
      <Popmenu
        open={open}
        onClose={() => setOpen(false)}
        ariaLabel={name}
        triggerRef={triggerRef}
        width={260}
        items={items}
      />
    </div>
  )
}

/** 宽度不够时把次要按钮收进「更多」。展开时记下放不下时需要的宽度，够了再展开，免得来回跳。 */
function useCollapseWhenCrowded(): {
  ref: React.RefObject<HTMLElement | null>
  collapsed: boolean
} {
  const ref = useRef<HTMLElement | null>(null)
  const [collapsed, setCollapsed] = useState(false)
  const needRef = useRef(0)
  const check = useCallback(() => {
    const el = ref.current
    if (!el) return
    setCollapsed((prev) => {
      if (!prev) {
        if (el.scrollWidth <= el.clientWidth) return false
        needRef.current = el.scrollWidth
        return true
      }
      return el.clientWidth < needRef.current
    })
  }, [])
  // 内容变了（保存时间出现、换语言）宽度也可能放不下：每次渲染后都量一次。
  useLayoutEffect(check)
  useEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(check)
    ro.observe(el)
    return () => ro.disconnect()
  }, [check])
  return { ref, collapsed }
}

interface ComposeActionHeaderProps {
  mode: ComposeTabDraftMode
  modeLocked: boolean
  onSwitchMode: (next: ComposeMode) => void
  busy: boolean
  /** 现在不能发送 / 保存的原因；能做时为 null。 */
  sendBlocked: string | null
  saveBlocked: string | null
  /** 还在上传的附件数。 */
  uploading: number
  sendPending: boolean
  savePending: boolean
  lastSavedAt: Date | null
  signature: string | null
  libraryPickerAvailable: boolean
  headerHint: string
  fileInputRef: React.MutableRefObject<HTMLInputElement | null>
  onSendClick: () => void
  onDiscard: () => void
  onSaveDraftClick: () => void
  onInsertSignature: () => void
  onOpenLibraryPicker: () => void
  onFilesSelected: (files: FileList | null) => void
  /** 让 AI 重新起草回复；不传时没有这个按钮（转发、写新邮件、草稿）。 */
  onAiRedraft?: () => void
  aiRedrafting?: boolean
  /** 让 AI 改写选中的文字或整封正文；不传时没有这个菜单。 */
  onAiRewrite?: (instruction: ComposeRewriteInstruction) => void
  aiRewriting?: boolean
  aiRewriteTarget?: 'selection' | 'whole'
  /** 现在不能改写的原因（远程 web 版、整封正文里有链接图片表格）；能改时为 null。 */
  aiRewriteBlocked?: string | null
}

/** Top Outlook-style compose action bar. */
export function ComposeActionHeader({
  mode,
  modeLocked,
  onSwitchMode,
  busy,
  sendBlocked,
  saveBlocked,
  uploading,
  sendPending,
  savePending,
  lastSavedAt,
  signature,
  libraryPickerAvailable,
  headerHint,
  fileInputRef,
  onSendClick,
  onDiscard,
  onSaveDraftClick,
  onInsertSignature,
  onOpenLibraryPicker,
  onFilesSelected,
  onAiRedraft,
  aiRedrafting = false,
  onAiRewrite,
  aiRewriting = false,
  aiRewriteTarget = 'whole',
  aiRewriteBlocked = null
}: ComposeActionHeaderProps): React.ReactElement {
  const { t } = useTranslation()
  const isDraftEdit = mode === 'draft-edit'
  // 发送、存草稿并关闭、丢弃、回复方式恒在；签名、附件、从资料库选在放不下时收进「更多」。
  const { ref: headerRef, collapsed } = useCollapseWhenCrowded()
  const attachLabel = t('compose.attach')
  const pickAttachment = (): void => fileInputRef.current?.click()
  // 还没有签名时「签名」照样能点：带去「设置 → 账户与同步」的签名一节。没有路由（测试、独立窗口
  // 外壳）时只说明去哪设置；写新邮件浮窗盖在页面上，跳过去也看不见，同样只说明。
  const router = useRouter({ warn: false })
  const openSignatureSettings =
    router && mode !== 'new'
      ? (): void => {
          void router.navigate({
            to: '/settings',
            search: { tab: 'accounts', anchor: SETTINGS_ANCHORS.signature }
          })
          scrollToAnchorWhenReady(SETTINGS_ANCHORS.signature)
        }
      : undefined
  const signatureAction = signature ? onInsertSignature : openSignatureSettings
  // 没有签名时的说明：能跳去设置就说清点了会离开、回来内容还在；不能跳就只说去哪添加。
  const signatureEmptyHint = t(
    openSignatureSettings ? 'compose.signatureEmptyGo' : 'compose.signatureEmpty'
  )
  const moreItems: PopmenuItem[] = [
    {
      kind: 'action',
      id: 'signature',
      label: t('compose.signature'),
      description: signature ? undefined : signatureEmptyHint,
      icon: <PencilIcon size={16} />,
      disabled: signatureAction === undefined || busy,
      onSelect: () => signatureAction?.()
    },
    {
      kind: 'action',
      id: 'attach',
      label: attachLabel,
      icon: <PaperclipIcon size={16} />,
      shortcutId: 'composeAttach',
      disabled: busy,
      onSelect: pickAttachment
    },
    ...(libraryPickerAvailable
      ? [
          {
            kind: 'action' as const,
            id: 'library',
            label: t('library.compose.pickFromLibrary'),
            icon: <FileDownIcon size={16} />,
            disabled: busy,
            onSelect: onOpenLibraryPicker
          }
        ]
      : [])
  ]
  return (
    <header
      ref={headerRef}
      className="flex h-12 shrink-0 items-center gap-1 border-b border-[var(--hairline)] px-4"
    >
      <HoverTip
        text={sendBlocked ?? t('compose.send')}
        shortcut={sendBlocked === null ? 'composeSend' : undefined}
        side="bottom"
        portal
      >
        <Button
          type="button"
          onClick={onSendClick}
          aria-disabled={sendBlocked !== null || undefined}
          aria-description={sendBlocked ?? undefined}
          className={cn(BAR_BUTTON, 'mr-1 px-3')}
        >
          {sendPending ? <Loader2 className="animate-spin" aria-hidden /> : <SendIcon />}
          {t('compose.send')}
        </Button>
      </HoverTip>
      <HoverTip
        asChild
        text={
          isDraftEdit
            ? t('compose.deleteDraft')
            : t('compose.discardHint', { n: UNDO_WINDOW_MS / 1000 })
        }
        side="bottom"
        portal
      >
        <Button
          type="button"
          variant="ghost"
          onClick={onDiscard}
          disabled={busy}
          className={BAR_BUTTON}
        >
          <Trash2Icon />
          {isDraftEdit ? t('compose.deleteDraft') : t('compose.discard')}
        </Button>
      </HoverTip>
      {/* 按钮是存完关闭；只存不关用 ⌘S，提示里写明。 */}
      <HoverTip
        text={
          saveBlocked ?? t('compose.saveDraftCloseHint', { key: shortcutDisplay('composeClose') })
        }
        shortcut={saveBlocked === null ? 'composeSaveDraft' : undefined}
        side="bottom"
        portal
      >
        <Button
          type="button"
          variant="ghost"
          onClick={onSaveDraftClick}
          aria-disabled={saveBlocked !== null || undefined}
          aria-description={saveBlocked ?? undefined}
          className={BAR_BUTTON}
        >
          {savePending ? <Loader2 className="animate-spin" aria-hidden /> : null}
          {t('compose.saveDraftClose')}
        </Button>
      </HoverTip>
      {uploading > 0 && (
        <span role="status" className="shrink-0 px-1 text-aux tabular-nums text-ink-fg-2">
          {t('compose.waitingUploads', { n: uploading })}
        </span>
      )}
      {lastSavedAt && (
        <span className="shrink-0 whitespace-nowrap px-1 text-aux tabular-nums text-ink-fg-2">
          {t('compose.savedAt', {
            time: lastSavedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
          })}
        </span>
      )}
      <span className="mx-1 h-4 w-px shrink-0 bg-[var(--hairline-strong)]" aria-hidden />
      {collapsed ? (
        <OverflowMenu items={moreItems} align="start" portal={false} className="shrink-0" />
      ) : (
        <>
          <HoverTip
            asChild
            text={signature ? t('compose.signatureInsert') : signatureEmptyHint}
            side="bottom"
            portal
          >
            <Button
              type="button"
              variant="ghost"
              onClick={() => signatureAction?.()}
              disabled={busy}
              aria-disabled={signatureAction === undefined || undefined}
              aria-description={signature ? undefined : signatureEmptyHint}
              className={BAR_BUTTON}
            >
              <PencilIcon />
              {t('compose.signature')}
            </Button>
          </HoverTip>
          <HoverTip asChild text={attachLabel} shortcut="composeAttach" side="bottom" portal>
            <Button
              type="button"
              variant="ghost"
              onClick={pickAttachment}
              disabled={busy}
              className={BAR_BUTTON}
            >
              <PaperclipIcon />
              {attachLabel}
            </Button>
          </HoverTip>
          {libraryPickerAvailable && (
            <Button
              type="button"
              variant="ghost"
              onClick={onOpenLibraryPicker}
              disabled={busy}
              className={BAR_BUTTON}
            >
              <FileDownIcon />
              {t('library.compose.pickFromLibrary')}
            </Button>
          )}
        </>
      )}
      {(onAiRedraft || onAiRewrite) && (
        <AiMenu
          busy={busy}
          onRedraft={onAiRedraft}
          redrafting={aiRedrafting}
          onRewrite={onAiRewrite}
          rewriting={aiRewriting}
          rewriteTarget={aiRewriteTarget}
          rewriteBlocked={aiRewriteBlocked}
        />
      )}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        aria-label={t('compose.attach')}
        onChange={(e) => {
          onFilesSelected(e.currentTarget.files)
          // 清空 value 让同一文件可重复选择 (删了再加回)。
          e.currentTarget.value = ''
        }}
      />
      <div className="ml-auto flex items-center gap-2 min-w-0">
        <ModeLabel mode={mode} disabled={modeLocked} onSwitch={onSwitchMode} />
        <span className="max-w-[220px] truncate text-aux text-ink-fg-2" title={headerHint}>
          {headerHint}
        </span>
      </div>
    </header>
  )
}

interface ComposeHeaderFieldsProps {
  selfEmail: string | null
  isNew: boolean
  to: string[]
  cc: string[]
  bcc: string[]
  subject: string
  importance: ComposeImportance
  ccVisible: boolean
  bccVisible: boolean
  onToChange: (next: string[]) => void
  onCcChange: (next: string[]) => void
  onBccChange: (next: string[]) => void
  onSubjectChange: (next: string) => void
  onImportanceChange: (next: ComposeImportance) => void
  onShowCc: () => void
  onShowBcc: () => void
  /** 收起抄送或密送，里面的人一并移除。 */
  onCollapse: (field: 'cc' | 'bcc') => void
  /** 各栏输入框里还没变成收件人的文字。 */
  onTyping: (field: RecipientKey, text: string) => void
  /** 显示在对应那一栏下方。 */
  recipientError: { field: RecipientKey; message: string } | null
  justAdded: string | null
}

/** 抄送 / 密送行末尾的 ×。里面有人时会一并移除，按钮上要写明。 */
function CollapseButton({
  label,
  onClick
}: {
  label: string
  onClick: () => void
}): React.ReactElement {
  return (
    <HoverTip asChild text={label} side="left">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        aria-label={label}
        onClick={onClick}
        className="-mr-1.5 size-6 text-ink-fg-2 [&_svg]:size-3.5"
      >
        <X aria-hidden />
      </Button>
    </HoverTip>
  )
}

/** Envelope header rows: From(read-only) / To / Cc·Bcc / Subject(with Importance). */
export function ComposeHeaderFields({
  selfEmail,
  isNew,
  to,
  cc,
  bcc,
  subject,
  importance,
  ccVisible,
  bccVisible,
  onToChange,
  onCcChange,
  onBccChange,
  onSubjectChange,
  onImportanceChange,
  onShowCc,
  onShowBcc,
  onCollapse,
  onTyping,
  recipientError,
  justAdded
}: ComposeHeaderFieldsProps): React.ReactElement {
  const { t } = useTranslation()
  const typing = useMemo(
    () => ({
      to: (text: string) => onTyping('to', text),
      cc: (text: string) => onTyping('cc', text),
      bcc: (text: string) => onTyping('bcc', text)
    }),
    [onTyping]
  )
  const errorOf = (field: RecipientKey): string | undefined =>
    recipientError?.field === field ? recipientError.message : undefined
  // 地址已经在另一栏时，说出是哪一栏，并能挪过来。
  const fields = { to, cc, bcc }
  const setters = { to: onToChange, cc: onCcChange, bcc: onBccChange }
  const has = (list: readonly string[], email: string): boolean =>
    list.some((v) => v.toLowerCase() === email.toLowerCase())
  const locate = (email: string): string | null => {
    const hit = (['to', 'cc', 'bcc'] as const).find((field) => has(fields[field], email))
    return hit === undefined ? null : t(`compose.${hit}`)
  }
  const moveTo = (target: RecipientKey) => (email: string) => {
    for (const field of ['to', 'cc', 'bcc'] as const) {
      if (field !== target && has(fields[field], email)) {
        setters[field](fields[field].filter((v) => v.toLowerCase() !== email.toLowerCase()))
      }
    }
    setters[target]([...fields[target], email])
  }
  return (
    <div className="shrink-0">
      <div className="folder-field-row">
        <span className="field-label">{t('compose.from')}</span>
        <div className="flex items-center gap-2 min-w-0">
          <SenderChip email={selfEmail} fallbackLabel={t('compose.fromUnknown')} />
        </div>
      </div>

      <RecipientField
        label={t('compose.to')}
        values={to}
        placeholder={t('compose.toPlaceholder')}
        onChange={onToChange}
        selfEmail={selfEmail}
        excludeEmails={[...cc, ...bcc]}
        locate={locate}
        onMoveHere={moveTo('to')}
        autoFocus={isNew}
        onInputChange={typing.to}
        error={errorOf('to')}
        justAdded={justAdded}
        trailing={
          (!ccVisible || !bccVisible) && (
            <div className="-mr-1.5 flex items-center">
              {!ccVisible && (
                <HoverTip asChild text={t('compose.showCc')} shortcut="composeShowCc">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={onShowCc}
                    className={cn(FIELD_BUTTON, 'font-normal')}
                  >
                    {t('compose.cc')}
                  </Button>
                </HoverTip>
              )}
              {!bccVisible && (
                <HoverTip asChild text={t('compose.showBcc')} shortcut="composeShowBcc">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={onShowBcc}
                    className={cn(FIELD_BUTTON, 'font-normal')}
                  >
                    {t('compose.bcc')}
                  </Button>
                </HoverTip>
              )}
            </div>
          )
        }
      />

      {ccVisible && (
        <RecipientField
          label={t('compose.cc')}
          values={cc}
          placeholder={t('compose.ccPlaceholder')}
          onChange={onCcChange}
          selfEmail={selfEmail}
          excludeEmails={[...to, ...bcc]}
          locate={locate}
          onMoveHere={moveTo('cc')}
          onInputChange={typing.cc}
          error={errorOf('cc')}
          trailing={
            <CollapseButton
              label={t(cc.length > 0 ? 'compose.ccClear' : 'compose.ccCollapse')}
              onClick={() => onCollapse('cc')}
            />
          }
        />
      )}
      {bccVisible && (
        <RecipientField
          label={t('compose.bcc')}
          values={bcc}
          placeholder={t('compose.bccPlaceholder')}
          onChange={onBccChange}
          selfEmail={selfEmail}
          excludeEmails={[...to, ...cc]}
          locate={locate}
          onMoveHere={moveTo('bcc')}
          onInputChange={typing.bcc}
          error={errorOf('bcc')}
          trailing={
            <CollapseButton
              label={t(bcc.length > 0 ? 'compose.bccClear' : 'compose.bccCollapse')}
              onClick={() => onCollapse('bcc')}
            />
          }
        />
      )}

      <div className="folder-field-row">
        <span className="field-label">{t('compose.subject')}</span>
        <input
          value={subject}
          placeholder={t('compose.subjectPlaceholder')}
          onChange={(e) => onSubjectChange(e.target.value)}
          aria-label={t('compose.subject')}
        />
        <ImportanceSelect value={importance} onChange={onImportanceChange} />
      </div>
    </div>
  )
}

const NOTICE_ICON = {
  ai: <SparklesIcon size={16} active={false} className="text-ink-fg-2" />,
  warn: <TriangleAlert size={16} className="text-warn" />,
  fail: <CircleAlert size={16} className="text-fail" />
}

/** 正文上方的一条说明加动作：恢复了上次的内容、建议回复晚到、读取失败。 */
export function ComposeNoticeBar({
  tone,
  message,
  hint,
  actionLabel,
  onAction,
  secondaryLabel,
  onSecondary,
  onDismiss
}: {
  /** ai：内容出自 AI。warn：需要留意。fail：出错。平常的说明不传。 */
  tone?: keyof typeof NOTICE_ICON
  message: string
  hint?: string
  actionLabel: string
  onAction: () => void
  secondaryLabel?: string
  onSecondary?: () => void
  onDismiss?: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <div
      role={tone === 'fail' ? undefined : 'status'}
      className="mx-4 mt-2 flex shrink-0 items-center gap-1 rounded-[var(--r-card)] bg-[var(--surface-card)] py-1.5 pl-3 pr-1.5 text-aux text-ink-fg-1"
    >
      {tone !== undefined && (
        <span aria-hidden className="mr-1.5 flex h-5 shrink-0 items-center self-start mt-1">
          {NOTICE_ICON[tone]}
        </span>
      )}
      <div className="mr-2 min-w-0 flex-1 py-1">
        {message}
        {hint !== undefined && <div className="text-ink-fg-2">{hint}</div>}
      </div>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={onAction}
        className="shrink-0 text-aux text-ink-fg"
      >
        {actionLabel}
      </Button>
      {secondaryLabel !== undefined && onSecondary !== undefined && (
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={onSecondary}
          className="shrink-0 text-aux text-ink-fg"
        >
          {secondaryLabel}
        </Button>
      )}
      {onDismiss !== undefined && (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          onClick={onDismiss}
          aria-label={t('compose.close')}
          className="size-7 shrink-0 text-ink-fg-2 [&_svg]:size-3.5"
        >
          <X aria-hidden />
        </Button>
      )}
    </div>
  )
}
