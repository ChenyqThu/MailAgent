// 邮件的 AI 分析：一块 Surface，从上到下是标题和状态、摘要、建议回复、其余字段，段与段之间一根
// 细线。标出「这是 AI 写的」只靠标题前的一个图标，不铺底色。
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

import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'

import { isWebBuild } from '@shared/lib/buildTarget'
import { cn } from '@shared/lib/cn'
import { CopyDetailsButton } from '@shared/components/feedback/QueryErrorState'
import {
  CircleCheckIcon,
  ClipboardCheckIcon,
  ClockIcon,
  CopyIcon,
  FilePenLineIcon,
  PencilIcon,
  ReplyIcon,
  SparklesIcon
} from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { CollapseChevron } from '@shared/components/ui/collapsible'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { OverflowMenu } from '@shared/components/ui/OverflowMenu'
import { StatusText, type StatusTextTone } from '@shared/components/ui/StatusText'
import { Surface } from '@shared/components/ui/Surface'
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

const PRIORITY_TONE: Record<AIPriority, StatusTextTone> = {
  critical: 'crit',
  urgent: 'urg',
  important: 'impt',
  normal: 'norm',
  low: 'low'
}

/** 标题下面的一段，和上一段之间一根细线。 */
const SECTION = 'border-t px-3 py-2 [border-color:var(--hairline)]'

function pickString(raw: Record<string, unknown> | null, key: string): string | null {
  if (!raw) return null
  const v = raw[key]
  return typeof v === 'string' && v.trim().length > 0 ? v : null
}

interface CellSpec {
  label: string
  value: React.ReactNode
}

// 建议回复（markdown）。默认露两行；主操作是在应用内回复，写进外部草稿的入口在「更多」里。
const REPLY_PREVIEW_LINES = 2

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
  const bodyId = useId()
  const [copied, setCopied] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const [editing, setEditing] = useState(false)
  const [body, setBody] = useState(markdown)
  // 后端现在存着的内容：回复面板按它预填，所以打开面板前 body 必须已经和它一致。
  const [persistedBody, setPersistedBody] = useState(markdown)
  const [crafting, setCrafting] = useState(false)
  const [saving, setSaving] = useState(false)
  // 用户保存过的版本：之后 markdown 再变（AI 重新分析）也不覆盖它。
  const [savedBody, setSavedBody] = useState<string | null>(null)
  // 两行放不下：标题才是展开按钮。
  const [long, setLong] = useState(false)
  const textRef = useRef<HTMLPreElement>(null)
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

  useLayoutEffect(() => {
    const el = textRef.current
    if (!el) return
    const measure = (): void => {
      const line = parseFloat(getComputedStyle(el).lineHeight)
      setLong(el.scrollHeight > line * REPLY_PREVIEW_LINES + 1)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(el)
    return () => observer.disconnect()
  }, [body, editing, expanded])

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
    setExpanded(true)
  }

  const expandFromText = (): void => {
    // 在文字上拖选不算点击。
    if (window.getSelection()?.isCollapsed === false) return
    setExpanded(true)
  }

  const title = (
    <span className="truncate">
      {t('ai.fields.replySuggestion')}
      {(savedBody !== null || body !== persistedBody) && (
        <span className="ml-1">· {t('ai.replySuggestion.editedTag')}</span>
      )}
    </span>
  )

  return (
    <div className={SECTION}>
      <div className="flex min-h-7 items-center gap-1">
        {long ? (
          <button
            type="button"
            onClick={() => setExpanded((v) => !v)}
            // 编辑时一直展开，不能把输入框收起来。
            disabled={editing}
            aria-label={t(expanded ? 'ai.replySuggestion.collapse' : 'ai.replySuggestion.expand')}
            aria-expanded={expanded}
            aria-controls={bodyId}
            className={cn(
              '-ml-1.5 flex h-7 min-w-0 items-center gap-1.5 rounded-[var(--r-ctl)] pl-1.5 pr-2 text-aux',
              'text-ink-fg-2 transition-colors duration-fast enabled:hover:bg-ink-fg/[0.06] enabled:hover:text-ink-fg',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70'
            )}
          >
            <CollapseChevron expanded={expanded} />
            {title}
          </button>
        ) : (
          <span className="flex min-w-0 text-aux text-ink-fg-2">{title}</span>
        )}
        <div className="ml-auto flex items-center gap-1">
          {editing ? (
            <>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={cancelEdit}
                disabled={saving}
              >
                {t('ai.replySuggestion.cancel')}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => void saveEdit()}
                disabled={saving || empty}
              >
                <ClipboardCheckIcon />
                {t('ai.replySuggestion.save')}
              </Button>
            </>
          ) : (
            <>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={startEdit}
                aria-label={t('ai.replySuggestion.edit')}
              >
                <PencilIcon />
                {t('ai.replySuggestion.edit')}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => void copy()}
                aria-label={t('ai.replySuggestion.copy')}
              >
                {copied ? <ClipboardCheckIcon active={false} /> : <CopyIcon />}
                {t(copied ? 'ai.replySuggestion.copied' : 'ai.replySuggestion.copy')}
              </Button>
              <OverflowMenu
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
                          icon: <FilePenLineIcon size={16} />,
                          disabled: crafting || empty,
                          onSelect: () => void craft()
                        }
                      ]
                }
              />
            </>
          )}
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => void replyWithThis()}
            disabled={saving || empty}
          >
            <ReplyIcon />
            {t('ai.replySuggestion.craft')}
          </Button>
        </div>
      </div>
      <div id={bodyId} className="pt-1">
        {editing ? (
          <textarea
            value={body}
            onChange={(e) => setBody(e.target.value)}
            readOnly={saving}
            aria-label={t('ai.fields.replySuggestion')}
            rows={Math.min(Math.max(body.split('\n').length, 5), 16)}
            className={cn(
              'block w-full resize-y rounded-[var(--r-ctl)] border border-ink-border bg-ink-1 px-2 py-1.5',
              'font-sans text-aux text-ink-fg',
              'focus:border-coral focus:outline-none'
            )}
          />
        ) : (
          <pre
            ref={textRef}
            // 键盘和读屏用标题那颗按钮展开。
            onClick={long && !expanded ? expandFromText : undefined}
            className={cn(
              'm-0 whitespace-pre-wrap break-words font-sans text-aux text-ink-fg',
              !expanded && 'line-clamp-2',
              long && !expanded && 'cursor-pointer'
            )}
          >
            {/* 收起时去掉空行，否则两行里只看得到一句称呼。 */}
            {expanded ? body : body.trim().replace(/\n\s*\n/g, '\n')}
          </pre>
        )}
      </div>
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

  // 只有优先级带颜色，其余字段是中性文字。
  const cells: CellSpec[] = []
  if (fields.ai_priority) {
    cells.push({
      label: t('ai.fields.priority'),
      value: (
        <StatusText tone={PRIORITY_TONE[fields.ai_priority]} className="font-medium">
          {t(`list.priority.${fields.ai_priority}`)}
        </StatusText>
      )
    })
  }
  if (actionLabel) cells.push({ label: t('ai.fields.action'), value: actionLabel })
  if (senderPriority) cells.push({ label: t('ai.fields.senderPriority'), value: senderPriority })
  if (category) cells.push({ label: t('ai.fields.category'), value: categoryLabel(category, t) })
  if (project) cells.push({ label: t('ai.fields.project'), value: project })
  if (urgencyReason) cells.push({ label: t('ai.fields.urgencyReason'), value: urgencyReason })

  // Total non-empty count surfaced in the header pill.
  const nonNullCount = cells.length + (summary ? 1 : 0) + (replyMarkdown ? 1 : 0)
  const failed = status === 'failed' || status === 'retrying'

  if (status === 'none' && nonNullCount === 0) {
    return (
      <section aria-label={t('ai.fields.title')} className="-mx-3">
        <Surface className="flex items-center gap-2 py-1 pl-3 pr-1">
          <SparklesIcon size={14} active={false} className="shrink-0 text-ink-fg-2" />
          <span className="text-aux text-ink-fg-2">{t('ai.fields.empty')}</span>
          <Button type="button" variant="ghost" size="sm" className="ml-auto" onClick={onRerun}>
            {t('ai.fields.analyze')}
          </Button>
        </Surface>
      </section>
    )
  }

  return (
    <section aria-label={t('ai.fields.title')} className="-mx-3">
      <Surface padding="none">
        <div className="flex items-center gap-2 px-3 pb-1.5 pt-2.5 text-aux">
          <SparklesIcon size={14} active={false} className="shrink-0 text-ink-fg-2" />
          <span className="shrink-0 font-medium tabular-nums text-ink-fg">
            {t('ai.fields.title')}
            {nonNullCount > 0 && ` · ${nonNullCount}`}
          </span>
          {(status === 'reviewed' || status === 'pending') && (
            <StatusText
              icon={
                status === 'reviewed' ? (
                  <CircleCheckIcon active={false} />
                ) : (
                  <ClockIcon active={false} />
                )
              }
            >
              {t(`ai.fields.status.${status}`)}
            </StatusText>
          )}
          {model && (
            <span className="ml-auto min-w-0 truncate font-mono text-meta text-ink-fg-2">
              {model}
            </span>
          )}
        </div>

        {failed && (
          <div className="flex items-center gap-1 pb-1.5 pl-3 pr-1">
            {fields.last_error ? (
              <HoverTip
                text={t(`ai.fields.errorReason.${aiErrorReason(fields.last_error)}`)}
                side="bottom"
                portal
              >
                <StatusText tone="warn" tabIndex={0}>
                  {t(`ai.fields.status.${status}`)}
                </StatusText>
              </HoverTip>
            ) : (
              <StatusText tone="warn">{t(`ai.fields.status.${status}`)}</StatusText>
            )}
            <Button type="button" variant="ghost" size="sm" className="ml-auto" onClick={onRerun}>
              {t('ai.fields.reanalyze')}
            </Button>
            {fields.last_error && <CopyDetailsButton details={fields.last_error} />}
          </div>
        )}

        {/* 摘要是打开正文前先看的一句，紧跟标题，中间不画线。 */}
        {summary && (
          <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-x-3 px-3 pb-2.5 text-aux">
            <span className="text-ink-fg-2">{t('ai.fields.summary')}</span>
            <span className="break-words text-ink-fg">{summary}</span>
          </div>
        )}

        {replyMarkdown && (
          <ReplyDraftHero markdown={replyMarkdown} internalId={internalId} onReply={onReply} />
        )}

        {cells.length > 0 && (
          <div className={cn(SECTION, 'flex flex-wrap gap-x-5 gap-y-1 text-aux')}>
            {cells.map((cell) => (
              <span key={cell.label} className="inline-flex min-w-0 items-baseline gap-1.5">
                <span className="shrink-0 text-ink-fg-2">{cell.label}</span>
                <span className="min-w-0 break-words text-ink-fg">{cell.value}</span>
              </span>
            ))}
          </div>
        )}
      </Surface>
    </section>
  )
}
