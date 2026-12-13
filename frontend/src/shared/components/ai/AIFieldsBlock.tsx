// Sprint 13 round 8 user feedback: "AI Summary 和 Suggest Reply 是最
// 重要的". Round 7 collapsed everything into a flat 3-col grid — the
// two cells that read like *actions* (Summary + Reply Suggestion) lost
// their visual hierarchy.  Round 8 brings them back as hero strips at
// the top of the block:
//
//   ┌─────────────────────────────────────────────────────────────────┐
//   │ Header (icon · title · N · status · model)                      │
//   ├─────────────────────────────────────────────────────────────────┤
//   │ ✦ Summary                                                       │
//   │ AI summary, 2-3 lines, coral-tinted hero strip                  │
//   ├─────────────────────────────────────────────────────────────────┤
//   │ ✎ Reply Suggestion                                              │
//   │ Markdown draft, accent-tinted strip (v3: 无内圈 ring), reply     │
//   ├─────────────────────────────────────────────────────────────────┤
//   │ Priority · Action · Sender · Category · Project · Urgency       │
//   │ (3-col grid, mockup divider style)                              │
//   └─────────────────────────────────────────────────────────────────┘
//
// Data feed:
//   ai_summary           — LLM labels_json key (was already wired)
//   reply_suggestion_md  — LLM labels_json key.  store.py used to pop
//                          this before saving the audit blob; round 8
//                          stopped stripping it so it survives into
//                          email.aiFields.labels_raw.
//
// Field-name discovery (kept from round 6 / 7 — labels_json key audit):
//   sqlite3 data/sync_store.db "SELECT DISTINCT json_each.key FROM
//   llm_processing, json_each(labels_json)"

import { Fragment, useEffect, useId, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'
import {
  AlertTriangle,
  Briefcase,
  ClipboardCheck,
  Copy,
  Cpu,
  FilePenLine,
  Flag,
  MessageSquare,
  Pencil,
  Reply,
  Sparkles,
  Tag,
  User,
  Wand2
} from 'lucide-react'

import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { isWebBuild } from '@shared/lib/buildTarget'
import { cn } from '@shared/lib/cn'
import { CopyDetailsButton } from '@shared/components/feedback/QueryErrorState'
import { StatusChip } from '@shared/components/feedback/StatusChip'
import { Button } from '@shared/components/ui/button'
import { CollapseChevron, CollapsibleRegion } from '@shared/components/ui/collapsible'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { OverflowMenu } from '@shared/components/ui/OverflowMenu'
import { asWriteError } from '@shared/lib/ipcErrors'
import { qk } from '@shared/lib/queryKeys'
import { actionTypeLabel, categoryLabel } from '@shared/lib/ai_labels'
import { toastFailure } from '@shared/lib/toastFailure'
import { useMailApi } from '@shared/hooks/useMailApi'
import { useMailBackendKind } from '@shared/hooks/useMailBackendKind'
import { toastError, toastSuccess } from '@shared/state/toast'
import type { AIFields, AIPriority, ComposeMode } from '@shared/api/types'

interface Props {
  fields: AIFields
  internalId: number
  onRerun: () => void
  rerunPending: boolean
  /** 打开应用内的回复面板；面板自己会读取已保存的建议回复来预填。 */
  onReply: (mode: ComposeMode) => void
}

const PRIORITY_TONE: Record<AIPriority, string> = {
  critical: 'text-crit',
  urgent: 'text-urg',
  important: 'text-impt',
  normal: 'text-norm',
  low: 'text-low'
}
const PRIORITY_DOT: Record<AIPriority, string> = {
  critical: 'bg-crit',
  urgent: 'bg-urg',
  important: 'bg-impt',
  normal: 'bg-norm',
  low: 'bg-low'
}
function pickString(raw: Record<string, unknown> | null, key: string): string | null {
  if (!raw) return null
  const v = raw[key]
  return typeof v === 'string' && v.trim().length > 0 ? v : null
}

type LucideIcon = React.ComponentType<{
  size?: number
  strokeWidth?: number
  className?: string
}>

interface CellSpec {
  label: string
  value: React.ReactNode
  Icon?: LucideIcon
}

// 建议回复（markdown）。默认展开；主操作是在应用内回复，写进外部草稿的入口在「更多」里。
function ReplyDraftHero({
  markdown,
  internalId,
  onReply
}: {
  markdown: string
  internalId: number
  onReply: (mode: ComposeMode) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const mailApi = useMailApi()
  const queryClient = useQueryClient()
  const backendKind = useMailBackendKind()
  const titleClass = useCjkMonoSwap('text-micro font-mono uppercase tracking-wider')
  const bodyId = useId()
  const [copied, setCopied] = useState(false)
  const [collapsed, setCollapsed] = useState(false)
  const [editing, setEditing] = useState(false)
  const [body, setBody] = useState(markdown)
  // 后端现在存着的内容：回复面板按它预填，所以打开面板前 body 必须已经和它一致。
  const [persistedBody, setPersistedBody] = useState(markdown)
  const [crafting, setCrafting] = useState(false)
  const [saving, setSaving] = useState(false)
  // 用户保存过的版本：之后 markdown 再变（AI 重新分析）也不覆盖它。
  const [savedBody, setSavedBody] = useState<string | null>(null)
  const mountedRef = useRef(false)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const [lastMarkdown, setLastMarkdown] = useState(markdown)
  if (markdown !== lastMarkdown) {
    setLastMarkdown(markdown)
    setPersistedBody(markdown)
    if (!editing && savedBody === null) setBody(markdown)
  }

  const empty = body.trim().length === 0

  const copy = async (): Promise<void> => {
    try {
      await navigator.clipboard.writeText(body)
      setCopied(true)
      setTimeout(() => setCopied(false), 1400)
    } catch {
      toastError(t('ai.replySuggestion.copyFail'))
    }
  }

  // Mail.app 邮件源：在 Mail.app 里打开一封回复草稿；Exchange 邮件源：写进服务器的草稿箱。
  const draftsOnServer = backendKind === 'davmail' || backendKind === 'outlook_com'
  const craft = async (): Promise<void> => {
    if (crafting) return
    setCrafting(true)
    try {
      await mailApi.email.createDraft({ internalId, body })
      toastSuccess(t(draftsOnServer ? 'ai.replySuggestion.savedToDrafts' : 'toolbarToast.draftOk'))
    } catch (err) {
      const code = asWriteError(err).code
      const key =
        code === 'E_AUTOMATION_DENIED'
          ? 'toolbarToast.draftFailAuto'
          : code === 'E_MAIL_NOT_RUNNING'
            ? 'toolbarToast.draftFailMail'
            : code === 'E_NO_MAILBOX'
              ? 'toolbarToast.draftFailNoBin'
              : 'toolbarToast.draftFailGeneric'
      toastFailure({
        title: t(key),
        error: err,
        t,
        detail: key === 'toolbarToast.draftFailGeneric' ? undefined : null
      })
    } finally {
      setCrafting(false)
    }
  }

  const cancelEdit = (): void => {
    setEditing(false)
    setBody(persistedBody)
    // AI 重新分析过的话，取消就是换成新建议，不再算用户的版本。
    if (persistedBody !== savedBody) setSavedBody(null)
  }

  /** 保存失败时停在编辑状态，修改不丢。 */
  const saveEdit = async (): Promise<boolean> => {
    setSaving(true)
    try {
      await mailApi.email.setReplySuggestion({ internalId, body })
      setPersistedBody(body)
      setSavedBody(body)
      setEditing(false)
      // 备好的回复内容是按旧建议生成的。只标记过期的话，回复面板打开时会先拿旧内容填进去。
      queryClient.removeQueries({ queryKey: qk.compose.plan(internalId) })
      void queryClient.invalidateQueries({ queryKey: qk.email.ai(internalId) })
      return true
    } catch (err) {
      toastFailure({ title: t('ai.replySuggestion.saveFail'), error: err, t })
      return false
    } finally {
      setSaving(false)
    }
  }

  const replyWithThis = async (): Promise<void> => {
    if (body !== persistedBody) {
      // 保存期间可能已经换了邮件，这时不再打开回复。
      if (!(await saveEdit()) || !mountedRef.current) return
    } else {
      setEditing(false)
      // 邮件打开后 AI 才写好建议的话，提前备好的回复内容里没有它。
      queryClient.removeQueries({ queryKey: qk.compose.plan(internalId) })
    }
    onReply('reply')
  }

  const startEdit = (): void => {
    setEditing(true)
    setCollapsed(false)
  }

  const actionBtn =
    'inline-flex items-center gap-1 px-2 py-1 rounded text-meta ' +
    'text-ink-fg-2 hover:text-ink-fg hover:bg-ink-4 transition-colors duration-fast ' +
    'disabled:opacity-50 disabled:hover:bg-transparent'

  return (
    <div
      // 主题 v3 tweak (2026-07-12 owner 实机 review): 去掉原 inset 1px accent
      // ring — 它贴着外层 .ai-fields 卡边框叠成「双重边框」, 比 SUMMARY 区显厚。
      // 区块身份只靠 accent 底色 + coral 标题表达。
      className="aif-reply px-4 py-2.5 border-b border-ink-border"
      style={{ background: 'rgb(var(--c-accent) / 0.04)' }}
    >
      {/* min-h 锁死行高 = 展开态最高子元素 (actionBtn: py-1 + text-meta 行高
          16 = 24px)。toggle 自己只有 py-1 + text-micro 行高 14 = 22px, 不锁
          的话展开时 actionBtn 一出现行高 22→24, items-center 把标题重新
          居中 → 标题视觉下沉 1px (owner 实机 review)。
          间距不放这里 (原 `!collapsed && 'mb-1'`) —— margin 没法跟着高度过渡,
          展开瞬间会硬跳; 改放进 CollapsibleRegion 的 bodyClassName。 */}
      <div className="flex min-h-[24px] items-center gap-2">
        {/* Whole title strip is a single click target — chevron + icon +
            caption all flip the collapsed state. Chevron rotates rather
            than swapping ChevronRight/ChevronDown so the vertical
            metrics stay identical between states (was a ~1px header
            jitter on toggle). Negative margins keep the hover halo
            tight without shifting siblings. */}
        <button
          type="button"
          onClick={() => setCollapsed((c) => !c)}
          aria-label={t(collapsed ? 'ai.replySuggestion.expand' : 'ai.replySuggestion.collapse')}
          aria-expanded={!collapsed}
          aria-controls={bodyId}
          className={cn(
            // Same padding box as actionBtn (px-2 py-1); the row's min-h above
            // is what actually pins the height, because the two differ in font
            // size (text-micro 14 vs text-meta 16) and would otherwise still
            // re-center the title 1px lower when the actionBtn siblings appear.
            'flex items-center gap-2 -ml-2 px-2 py-1 rounded cursor-pointer',
            'hover:bg-coral/10 transition-colors duration-fast'
          )}
        >
          <CollapseChevron expanded={!collapsed} strokeWidth={2.25} className="text-coral" />
          <MessageSquare size={12} strokeWidth={2.25} className="text-coral" />
          <span className={cn(titleClass, 'text-coral')} style={{ letterSpacing: '0.08em' }}>
            {t('ai.fields.replySuggestion')}
            {(savedBody !== null || body !== persistedBody) && (
              <span className="ml-1 text-ink-fg-2 normal-case">
                · {t('ai.replySuggestion.editedTag')}
              </span>
            )}
          </span>
        </button>
        {!collapsed && (
          <div className="ml-auto flex items-center gap-1">
            {editing ? (
              <>
                <button type="button" onClick={cancelEdit} disabled={saving} className={actionBtn}>
                  {t('ai.replySuggestion.cancel')}
                </button>
                <button
                  type="button"
                  onClick={() => void saveEdit()}
                  disabled={saving || empty}
                  className={actionBtn}
                >
                  <ClipboardCheck size={12} strokeWidth={2.25} />
                  {t('ai.replySuggestion.save')}
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  onClick={startEdit}
                  aria-label={t('ai.replySuggestion.edit')}
                  className={actionBtn}
                >
                  <Pencil size={12} strokeWidth={2.25} />
                  {t('ai.replySuggestion.edit')}
                </button>
                <button
                  type="button"
                  onClick={() => void copy()}
                  aria-label={t('ai.replySuggestion.copy')}
                  className={actionBtn}
                >
                  {copied ? (
                    <ClipboardCheck size={12} strokeWidth={2.25} />
                  ) : (
                    <Copy size={12} strokeWidth={2.25} />
                  )}
                  {t(copied ? 'ai.replySuggestion.copied' : 'ai.replySuggestion.copy')}
                </button>
                <OverflowMenu
                  className="h-6 w-6"
                  items={
                    // 网页版没有这条写入通道。
                    isWebBuild()
                      ? []
                      : [
                          {
                            kind: 'action',
                            id: 'external-draft',
                            label: t(
                              draftsOnServer
                                ? 'ai.replySuggestion.saveToDrafts'
                                : 'ai.replySuggestion.openInMailApp'
                            ),
                            icon: <FilePenLine size={13} />,
                            disabled: crafting || empty,
                            onSelect: () => void craft()
                          }
                        ]
                  }
                />
              </>
            )}
            <button
              type="button"
              onClick={() => void replyWithThis()}
              disabled={saving || empty}
              className={cn(actionBtn, 'text-coral hover:text-coral')}
            >
              <Reply size={12} strokeWidth={2.25} />
              {t('ai.replySuggestion.craft')}
            </button>
          </div>
        )}
      </div>
      <CollapsibleRegion expanded={!collapsed} id={bodyId} bodyClassName="pt-1">
        {editing ? (
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            readOnly={saving}
            aria-label={t('ai.fields.replySuggestion')}
            rows={Math.min(Math.max(body.split('\n').length, 5), 16)}
            className={cn(
              'w-full px-2 py-1.5 rounded border border-ink-border-soft',
              'bg-ink-2/55 text-aux text-ink-fg leading-snug font-sans',
              'focus:outline-none focus:border-coral resize-y'
            )}
          />
        ) : (
          <pre
            className={cn(
              'text-aux text-ink-fg leading-snug font-sans whitespace-pre-wrap break-words m-0'
              // Sprint 14 round 14 — no max-height / inner scrollbar; the
              // outer email-pane container is the single scroll surface,
              // long replies push the rest of the page down.
            )}
          >
            {body}
          </pre>
        )}
      </CollapsibleRegion>
    </div>
  )
}

type AnalysisStatus = 'none' | 'pending' | 'retrying' | 'failed' | 'reviewed'

// `ai_review_status` 把失败也归成 pending，只在拿不到原始状态时才用它。
function analysisStatusOf(fields: AIFields, rerunPending: boolean): AnalysisStatus {
  if (rerunPending) return 'pending'
  switch (fields.llm_status) {
    case 'gave_up':
      return 'failed'
    case 'failed':
      return 'retrying'
    case 'pending':
      return 'pending'
    case 'success':
      return 'reviewed'
    default:
      return fields.ai_review_status ?? 'none'
  }
}

type AiErrorReason = 'timeout' | 'quota' | 'tooLong' | 'auth' | 'model' | 'notion' | 'other'

// 分析失败时后端只存了一句原始报错（多是英文异常）。按关键词归成几类说人话，原文只进「复制详情」。
const AI_ERROR_PATTERNS: ReadonlyArray<readonly [AiErrorReason, RegExp]> = [
  ['notion', /notion_page_id|not synced to notion/i],
  ['auth', /\b401\b|\b403\b|unauthori[sz]ed|api[ _-]?key|authentication|permission denied/i],
  ['quota', /\b429\b|rate.?limit|quota|insufficient|credit|billing|balance/i],
  ['tooLong', /context.?length|too long|maximum.*tokens|token limit|max_tokens|\b413\b/i],
  ['timeout', /time(d)?.?out|deadline/i],
  [
    'model',
    /model.*(not found|does not exist|unavailable)|overloaded|\b5\d\d\b|upstream|unavailable/i
  ]
]

function aiErrorReason(raw: string): AiErrorReason {
  return AI_ERROR_PATTERNS.find(([, re]) => re.test(raw))?.[0] ?? 'other'
}

export function AIFieldsBlock({
  fields,
  internalId,
  onRerun,
  rerunPending,
  onReply
}: Props): React.ReactElement {
  const { t } = useTranslation()
  const titleClass = useCjkMonoSwap('text-meta font-mono uppercase tracking-wider')
  const labelClass = useCjkMonoSwap('text-micro font-mono uppercase tracking-wider')
  const raw = fields.labels_raw
  const status = analysisStatusOf(fields, rerunPending)

  const summary = pickString(raw, 'ai_summary') ?? pickString(raw, 'summary')
  const replyMarkdown =
    pickString(raw, 'reply_suggestion_md') ?? pickString(raw, 'reply_suggestion')
  const category = pickString(raw, 'category')
  const project = pickString(raw, 'related_project') ?? pickString(raw, 'project')
  const senderPriority = pickString(raw, 'sender_priority')
  const urgencyReason = pickString(raw, 'urgency_reason')
  // AI 模型/来源: 优先 fields.ai_model (llm_processing.model 列, 新路径), fallback
  // labels_json.model (老数据兼容; agent 现只写列不写 labels_json → 之前头部空了)。
  const model = fields.ai_model ?? pickString(raw, 'model')
  const actionLabel = actionTypeLabel(fields.ai_action, t)

  // Secondary classifiers — keep the grid mockup-faithful but trimmed
  // to the high-signal cells the user actually reads.
  const cells: CellSpec[] = []
  if (fields.ai_priority) {
    cells.push({
      label: t('ai.fields.priority'),
      Icon: Flag,
      value: (
        <span
          className={cn(
            'inline-flex items-center gap-1.5 font-medium',
            PRIORITY_TONE[fields.ai_priority]
          )}
        >
          <span className={cn('w-1.5 h-1.5 rounded-full', PRIORITY_DOT[fields.ai_priority])} />
          {t(`list.priority.${fields.ai_priority}`)}
        </span>
      )
    })
  }
  if (actionLabel) {
    cells.push({
      label: t('ai.fields.action'),
      Icon: Wand2,
      value: <span className="text-ink-fg">{actionLabel}</span>
    })
  }
  if (senderPriority) {
    cells.push({
      label: t('ai.fields.senderPriority'),
      Icon: User,
      value: (
        <span className="inline-flex items-center gap-1.5 text-impt">
          <span className="w-1.5 h-1.5 rounded-full bg-impt" />
          {senderPriority}
        </span>
      )
    })
  }
  if (category) {
    cells.push({ label: t('ai.fields.category'), Icon: Tag, value: categoryLabel(category, t) })
  }
  if (project) cells.push({ label: t('ai.fields.project'), Icon: Briefcase, value: project })
  if (urgencyReason) {
    cells.push({
      label: t('ai.fields.urgencyReason'),
      Icon: AlertTriangle,
      value: <span className="text-urg">{urgencyReason}</span>
    })
  }

  // Total non-empty count surfaced in the header pill.
  const nonNullCount = cells.length + (summary ? 1 : 0) + (replyMarkdown ? 1 : 0)
  const failed = status === 'failed' || status === 'retrying'

  if (status === 'none' && nonNullCount === 0) {
    return (
      <section
        aria-label={t('ai.fields.title')}
        className="ai-fields flex items-center gap-2 rounded-[var(--r-card)] border border-ink-border px-4 py-1.5"
      >
        <Cpu size={12} strokeWidth={2} className="shrink-0 text-info" />
        <span className="text-aux text-ink-fg-2">{t('ai.fields.empty')}</span>
        <Button variant="ghost" size="sm" className="ml-auto" onClick={onRerun}>
          {t('ai.fields.analyze')}
        </Button>
      </section>
    )
  }

  return (
    <section
      aria-label={t('ai.fields.title')}
      // 主题 v3 C8/批 4: 卡片档圆角 rounded-lg(8) → --r-card(12)
      className="ai-fields rounded-[var(--r-card)] border border-ink-border overflow-hidden"
    >
      {/* Header — icon + title · N + status chip + model name.
          主题 v2 round 5 续: title/底部汇总栏实底 (bg-ink-2/3) 在玻璃上
          读纯黑色块 → 半透化 + 分隔线 hairline (用户反馈)。 */}
      <div
        className={cn(
          'px-4 py-1.5 flex items-center justify-between',
          (nonNullCount > 0 || failed) && 'border-b [border-bottom-color:var(--hairline)]'
        )}
      >
        <div className="flex items-center gap-2">
          <Cpu size={12} strokeWidth={2} className="text-info" />
          <span className={cn(titleClass, 'text-ink-fg-1')} style={{ letterSpacing: '0.06em' }}>
            {t('ai.fields.title')}
            {nonNullCount > 0 && ` · ${nonNullCount}`}
          </span>
          {(status === 'reviewed' || status === 'pending') && (
            <StatusChip
              tone={status === 'reviewed' ? 'ok' : 'pending'}
              label={t(`ai.fields.status.${status}`)}
            />
          )}
        </div>
        {model && <div className="text-meta font-mono text-ink-fg-1">{model}</div>}
      </div>

      {failed && (
        <div
          className={cn(
            'px-4 py-1.5 flex items-center gap-2',
            nonNullCount > 0 && 'border-b border-ink-border'
          )}
        >
          <AlertTriangle size={12} strokeWidth={2} className="shrink-0 text-warn" />
          {fields.last_error ? (
            <HoverTip
              text={t(`ai.fields.errorReason.${aiErrorReason(fields.last_error)}`)}
              side="bottom"
              portal
            >
              <span tabIndex={0} className="text-aux text-ink-fg-1">
                {t(`ai.fields.status.${status}`)}
              </span>
            </HoverTip>
          ) : (
            <span className="text-aux text-ink-fg-1">{t(`ai.fields.status.${status}`)}</span>
          )}
          <Button variant="ghost" size="sm" className="ml-auto" onClick={onRerun}>
            {t('ai.fields.reanalyze')}
          </Button>
          {fields.last_error && <CopyDetailsButton details={fields.last_error} />}
        </div>
      )}

      {/* Summary hero — coral-tinted strip.  This is the single sentence
          the user reads first to decide whether to open the body. */}
      {summary && (
        <div
          className="aif-summary px-4 py-2 border-b border-ink-border"
          style={{ background: 'rgb(var(--c-accent) / 0.06)' }}
        >
          <div className="flex items-center gap-2 mb-1">
            <Sparkles size={11} strokeWidth={2.25} className="text-coral" />
            <span className={cn(labelClass, 'text-coral')} style={{ letterSpacing: '0.08em' }}>
              {t('ai.fields.summary')}
            </span>
          </div>
          <div className="text-aux text-ink-fg leading-snug">{summary}</div>
        </div>
      )}

      {/* Reply Suggestion hero — accent-ringed draft card with collapse /
          edit / copy / reply-in-app actions. */}
      {replyMarkdown && (
        <ReplyDraftHero markdown={replyMarkdown} internalId={internalId} onReply={onReply} />
      )}

      {/* Secondary cells — inline 紧凑布局, label·value · pipe · label·value…
          空间不够 flex-wrap 换行. 之前 3-col grid 把每个 cell 撑成 padded box
          视觉太"窒息"; 新版只用一行 px-4 py-2 容器, gap-x-3 分隔 pair, items
          内 label-value 用 gap-1.5 紧靠. whitespace-nowrap 保证 pair 不被拆散. */}
      {/* 主题 v3 tweak (2026-07-12): 去掉本行原有的 border-t hairline —
          上方相邻区块 (summary / reply) 各自带 border-b, 再叠 border-t 就是
          两条线摞成的「厚边框」(owner 实机 review 点名)。 */}
      {cells.length > 0 && (
        <div className="px-4 py-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-aux text-ink-fg-1">
          {cells.map((cell, idx) => (
            <Fragment key={`${cell.label}-${idx}`}>
              {idx > 0 && (
                <span className="text-ink-fg-3 select-none" aria-hidden>
                  |
                </span>
              )}
              <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                {cell.Icon && (
                  <cell.Icon size={12} strokeWidth={2} className="text-ink-fg-3 shrink-0" />
                )}
                <span
                  className={cn(labelClass, 'text-ink-fg-2')}
                  style={{ letterSpacing: '0.08em' }}
                >
                  {cell.label}
                </span>
                {cell.value}
              </span>
            </Fragment>
          ))}
        </div>
      )}
    </section>
  )
}
