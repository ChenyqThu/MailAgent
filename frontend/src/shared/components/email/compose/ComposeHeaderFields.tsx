// Compose pure presentation headers extracted from ComposePanel:
// ComposeActionHeader (Outlook-style top action toolbar) and
// ComposeHeaderFields (From / To / Cc / Bcc / Subject + Importance).

import { useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ChevronDown,
  FileDown,
  Flag,
  Loader2,
  Paperclip,
  PenLine,
  RotateCcw,
  Send,
  Sparkles,
  Trash2,
  Wand2,
  X
} from 'lucide-react'

import { cn } from '@shared/lib/cn'
import { shortcutHint } from '@shared/lib/formatShortcut'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Popmenu } from '@shared/components/ui/Popmenu'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import type {
  ComposeImportance,
  ComposeMode,
  ComposeRewriteInstruction
} from '@shared/api/types'

import { isOverlayMode, type ComposeTabDraftMode } from './composeTabDraft'
import { RecipientField } from './RecipientField'
import { SenderChip } from './SenderChip'
import type { RecipientKey } from './useRecipientUndo'

const IMPORTANCE_OPTS: ReadonlyArray<{ value: ComposeImportance; key: string }> = [
  { value: 'high', key: 'compose.importanceHigh' },
  { value: 'normal', key: 'compose.importanceNormal' },
  { value: 'low', key: 'compose.importanceLow' }
]

/** 重要性下拉 — 主题行右侧 (Outlook 同位)。high 用 warn 色旗标, low 灰旗, normal 朴素。 */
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
  const tone = value === 'high' ? 'text-warn' : value === 'low' ? 'text-ink-fg-3' : 'text-ink-fg-2'
  const current = t(
    IMPORTANCE_OPTS.find((o) => o.value === value)?.key ?? 'compose.importanceNormal'
  )
  return (
    <div className="relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${t('compose.importance')}: ${current}`}
        title={t('compose.importance')}
        className={cn(
          'inline-flex items-center gap-1 rounded-[var(--r-ctl)] px-1.5 py-0.5 text-meta font-mono',
          'hover:bg-ink-3/60 transition-colors duration-fast',
          tone
        )}
      >
        <Flag size={12} strokeWidth={2} fill={value === 'high' ? 'currentColor' : 'none'} />
        {current}
        <ChevronDown size={11} strokeWidth={2} />
      </button>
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
      <span className="shrink-0 text-meta font-medium text-ink-fg">
        {t('compose.modeDraftEdit')}
      </span>
    )
  }
  return (
    <div className="relative shrink-0">
      <button
        ref={triggerRef}
        type="button"
        disabled={disabled}
        onClick={() => setOpen((v) => !v)}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`${t('compose.modeSwitch')}: ${t(MODE_LABELS[mode])}`}
        className="inline-flex items-center gap-1 rounded-[var(--r-ctl)] px-1.5 py-1 text-meta font-medium text-ink-fg transition-colors duration-fast hover:bg-ink-3/60 disabled:opacity-50"
      >
        {t(MODE_LABELS[mode])}
        <ChevronDown size={11} strokeWidth={2} />
      </button>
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

/** AI 改写菜单：选中了文字只改选中的部分，没选中就改整封正文。 */
function AiRewriteMenu({
  disabled,
  working,
  onRewrite
}: {
  disabled: boolean
  working: boolean
  onRewrite: (instruction: ComposeRewriteInstruction) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  return (
    <div className="relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        disabled={disabled || working}
        aria-busy={working || undefined}
        aria-haspopup="menu"
        aria-expanded={open}
        className="gbtn gbtn-bare"
        style={{ height: '34px' }}
        title={t('compose.aiRewrite.menuHint')}
      >
        {working ? (
          <Loader2 size={13} strokeWidth={2} className="animate-spin" />
        ) : (
          <Wand2 size={13} strokeWidth={2} />
        )}
        {working ? t('compose.aiRewrite.working') : t('compose.aiRewrite.menu')}
        <ChevronDown size={11} strokeWidth={2} />
      </button>
      <Popmenu
        open={open}
        onClose={() => setOpen(false)}
        ariaLabel={t('compose.aiRewrite.menu')}
        triggerRef={triggerRef}
        width={200}
        items={REWRITE_OPTS.map((instruction) => ({
          kind: 'action' as const,
          id: instruction,
          label: t(`compose.aiRewrite.${instruction}`),
          onSelect: () => onRewrite(instruction)
        }))}
      />
    </div>
  )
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
  aiRewriting = false
}: ComposeActionHeaderProps): React.ReactElement {
  const { t } = useTranslation()
  const isDraftEdit = mode === 'draft-edit'
  return (
    <header className="h-12 shrink-0 border-b border-ink-border/60 flex items-center gap-1.5 px-3">
      <HoverTip
        text={sendBlocked ?? t('compose.send')}
        shortcut={sendBlocked === null ? 'composeSend' : undefined}
        side="bottom"
        portal
      >
        <button
          type="button"
          onClick={onSendClick}
          aria-disabled={sendBlocked !== null || undefined}
          aria-description={sendBlocked ?? undefined}
          className="gbtn gbtn-primary"
          style={{ height: '34px' }}
        >
          {sendPending ? (
            <Loader2 size={13} strokeWidth={2} className="animate-spin" />
          ) : (
            <Send size={13} strokeWidth={2} />
          )}
          {t('compose.send')}
        </button>
      </HoverTip>
      <button
        type="button"
        onClick={onDiscard}
        disabled={busy}
        className="gbtn gbtn-bare"
        style={{ height: '34px' }}
      >
        <Trash2 size={13} strokeWidth={2} />
        {isDraftEdit ? t('compose.deleteDraft') : t('compose.discard')}
      </button>
      {/* 按钮是存完关闭；只存不关用 ⌘S，提示里写明。 */}
      <HoverTip
        text={saveBlocked ?? t('compose.saveDraftCloseHint')}
        shortcut={saveBlocked === null ? 'composeSaveDraft' : undefined}
        side="bottom"
        portal
      >
        <button
          type="button"
          onClick={onSaveDraftClick}
          aria-disabled={saveBlocked !== null || undefined}
          aria-description={saveBlocked ?? undefined}
          className="gbtn"
          style={{ height: '34px' }}
        >
          {savePending ? <Loader2 size={13} strokeWidth={2} className="animate-spin" /> : null}
          {t('compose.saveDraftClose')}
        </button>
      </HoverTip>
      {uploading > 0 && (
        <span role="status" className="shrink-0 text-aux text-ink-fg-2">
          {t('compose.waitingUploads', { n: uploading })}
        </span>
      )}
      {lastSavedAt && (
        <span className="text-meta font-mono text-ink-fg-3">
          {t('compose.savedAt', {
            time: lastSavedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
          })}
        </span>
      )}
      <span className="w-px h-5 bg-ink-border-soft mx-1" aria-hidden />
      <button
        type="button"
        onClick={onInsertSignature}
        disabled={!signature || busy}
        className="gbtn gbtn-bare"
        style={{ height: '34px' }}
        title={signature ? t('compose.signatureInsert') : t('compose.signatureEmpty')}
      >
        <PenLine size={13} strokeWidth={2} />
        {t('compose.signature')}
      </button>
      <button
        type="button"
        onClick={() => fileInputRef.current?.click()}
        disabled={busy}
        className="gbtn gbtn-bare"
        style={{ height: '34px' }}
        title={shortcutHint(t('compose.attach'), 'composeAttach')}
      >
        <Paperclip size={13} strokeWidth={2} />
        {t('compose.attach')}
      </button>
      {libraryPickerAvailable && (
        <button
          type="button"
          onClick={onOpenLibraryPicker}
          disabled={busy}
          className="gbtn gbtn-bare"
          style={{ height: '34px' }}
          title={t('library.compose.pickFromLibrary')}
        >
          <FileDown size={13} strokeWidth={2} />
          {t('library.compose.pickFromLibrary')}
        </button>
      )}
      {onAiRedraft && (
        <button
          type="button"
          onClick={onAiRedraft}
          disabled={busy || aiRedrafting}
          aria-busy={aiRedrafting || undefined}
          className="gbtn gbtn-bare"
          style={{ height: '34px' }}
          title={t('compose.aiRedraftHint')}
        >
          {aiRedrafting ? (
            <Loader2 size={13} strokeWidth={2} className="animate-spin" />
          ) : (
            <Sparkles size={13} strokeWidth={2} />
          )}
          {aiRedrafting ? t('compose.aiRedrafting') : t('compose.aiRedraft')}
        </button>
      )}
      {onAiRewrite && (
        <AiRewriteMenu disabled={busy} working={aiRewriting} onRewrite={onAiRewrite} />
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
        <span className="text-meta text-ink-fg-2 truncate max-w-[220px]" title={headerHint}>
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
    <HoverTip text={label} side="left" className="absolute right-3 top-2.5">
      <button
        type="button"
        aria-label={label}
        onClick={onClick}
        className="p-1 rounded-[var(--r-ctl)] text-ink-fg-3 hover:text-ink-fg hover:bg-ink-3/60 transition-colors duration-fast"
      >
        <X size={13} strokeWidth={2} />
      </button>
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
  const showRowClass = useCjkMonoSwap('text-meta font-mono')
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
    <div className="border-b border-ink-border/60 shrink-0">
      <div className="folder-field-row">
        <span className="field-label">{t('compose.from')}</span>
        <div className="flex items-center gap-2 min-w-0">
          <SenderChip email={selfEmail} fallbackLabel={t('compose.fromUnknown')} />
        </div>
        <span />
      </div>

      <div className="relative">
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
        />
        {(!ccVisible || !bccVisible) && (
          <div
            className={cn(
              'absolute right-3 top-2 flex items-center gap-1 text-ink-fg-2',
              showRowClass
            )}
          >
            {!ccVisible && (
              <button
                type="button"
                onClick={onShowCc}
                title={shortcutHint(t('compose.showCc'), 'composeShowCc')}
                className="px-1.5 py-0.5 rounded hover:bg-ink-3/60 hover:text-ink-fg transition-colors duration-fast"
              >
                {t('compose.cc')}
              </button>
            )}
            {!ccVisible && !bccVisible && <span className="text-ink-fg-3">·</span>}
            {!bccVisible && (
              <button
                type="button"
                onClick={onShowBcc}
                title={shortcutHint(t('compose.showBcc'), 'composeShowBcc')}
                className="px-1.5 py-0.5 rounded hover:bg-ink-3/60 hover:text-ink-fg transition-colors duration-fast"
              >
                {t('compose.bcc')}
              </button>
            )}
          </div>
        )}
      </div>

      {ccVisible && (
        <div className="relative">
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
          />
          <CollapseButton
            label={t(cc.length > 0 ? 'compose.ccClear' : 'compose.ccCollapse')}
            onClick={() => onCollapse('cc')}
          />
        </div>
      )}
      {bccVisible && (
        <div className="relative">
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
          />
          <CollapseButton
            label={t(bcc.length > 0 ? 'compose.bccClear' : 'compose.bccCollapse')}
            onClick={() => onCollapse('bcc')}
          />
        </div>
      )}

      <div className="folder-field-row">
        <span className="field-label">{t('compose.subject')}</span>
        <input
          className="text-aux font-medium"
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

/** draftPlan 失败 banner (reply/forward only) — 收件人/正文预填失败时显式告知 + 重试。 */
export function ComposePlanErrorBanner({
  title,
  hint,
  onRetry
}: {
  title: string
  hint: string
  onRetry: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <div className="border-b border-ink-border/60 shrink-0 px-4 py-3 flex items-start gap-3 bg-fail/10">
      <div className="flex-1 text-aux text-fail">
        <div className="font-medium">{title}</div>
        <div className="text-meta text-ink-fg-2 mt-0.5">{hint}</div>
      </div>
      <button
        type="button"
        onClick={onRetry}
        className="shrink-0 px-2.5 py-1.5 rounded text-aux text-fail hover:bg-fail/15 transition-colors duration-fast inline-flex items-center gap-1.5"
      >
        <RotateCcw size={11} strokeWidth={2} />
        {t('compose.planRetry')}
      </button>
    </div>
  )
}

/** 正文上方的一行说明加动作：恢复了上次的内容、建议回复晚到。 */
export function ComposeNoticeBar({
  message,
  actionLabel,
  onAction,
  onDismiss
}: {
  message: string
  actionLabel: string
  onAction: () => void
  onDismiss: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <div
      role="status"
      className="border-b border-ink-border/60 shrink-0 px-4 py-2 flex items-center gap-3 bg-ink-2/60 text-aux text-ink-fg-1"
    >
      <span className="min-w-0 flex-1">{message}</span>
      <button
        type="button"
        onClick={onAction}
        className="shrink-0 rounded px-2 py-1 font-medium text-coral transition-colors duration-fast hover:bg-coral/10"
      >
        {actionLabel}
      </button>
      <button
        type="button"
        onClick={onDismiss}
        aria-label={t('compose.close')}
        className="shrink-0 rounded p-1 text-ink-fg-3 transition-colors duration-fast hover:text-ink-fg"
      >
        <X size={13} strokeWidth={2} />
      </button>
    </div>
  )
}
