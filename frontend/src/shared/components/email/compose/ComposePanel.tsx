// Compose panel — 撰写 / 回复 / 回复所有 / 转发 / 草稿编辑 composer。
// 布局参考 Outlook: 顶部动作工具栏 (发送/放弃/[保存草稿]/签名) + From(只读)/To/
// Cc·Bcc/Subject(右侧 重要性) 表头 + 格式工具栏 + 正文 + 原文引用块。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import {
  getTextBetween,
  getTextSerializersFromSchema,
  useEditor,
  type UseEditorOptions
} from '@tiptap/react'
import { FileDown, PenLine, Save, Send, Sparkles, Trash2, UserPlus, Wand2 } from 'lucide-react'

import { Paperclip, PaperclipIcon } from '@shared/components/icons'
import { CollapseChevron } from '@shared/components/ui/collapsible'
import { cn } from '@shared/lib/cn'
import { matchesKeymap, useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { useMailApi } from '@shared/hooks/useMailApi'
import { isEditableTarget, isInsideOverlay } from '@shared/hooks/useShortcut'
import { toastInfo, toastSuccess, useToastStore } from '@shared/state/toast'
import { useActiveEmail } from '@shared/state/active-email'
import { registerDraftEditor, useComposeStore } from '@shared/state/compose'
import { useComposeNewStore } from '@shared/state/compose-new'
import { offerUndo, useDeferredHidden } from '@shared/lib/deferredCommit'
import { describeError } from '@shared/lib/describeError'
import { asWriteError } from '@shared/lib/ipcErrors'
import { toastFailure } from '@shared/lib/toastFailure'
import { qk } from '@shared/lib/queryKeys'
import { sanitizeEmailHtml } from '@shared/lib/emailSanitize'
import { parseAddressList } from '@shared/lib/mail_parse'
import { assessDraftHtml } from '@shared/lib/draftHtmlGate'
import {
  serializeEmailComposerHtml,
  stripComposeLineHeightWrapper
} from '@shared/lib/emailComposerHtml'
import { useAppearance } from '@shared/state/appearance'
import { plaintextToHtml } from '@shared/lib/plaintext_html'
import { closeHistory } from '@tiptap/pm/history'
import { splitQuoteHtml } from '@shared/lib/quoteSplit'
import { LibraryFilePickerDialog } from '@shared/components/library/LibraryFilePickerDialog'
import { useRegisterPaletteCommands } from '@shared/components/command/paletteCommands'
import { desktopMacEnabled } from '@shared/navigation/useNavGates'
import { caps } from '@shared/lib/caps'
import { isDraftsMailbox } from '@shared/lib/mailboxSemantics'
import {
  forgetSavedReply,
  forgetSavedReplyRow,
  rememberSavedReply,
  savedRepliesFor,
  stashComposeHandoff,
  type ComposePlace,
  type ComposeRestore
} from '@shared/state/compose-recovery'
import type {
  ComposeDraftOpts,
  ComposeImportance,
  ComposeMode,
  ComposeRewriteInstruction,
  ComposeWireMode,
  ContactSuggestion,
  DraftPlanResult,
  EmailDetail
} from '@shared/api/types'

import { EmailBodyFrame } from '../EmailBodyFrame'
import {
  hasAttachmentSource,
  isOverlayMode,
  type ComposeTabDraft,
  type ComposeTabDraftAttachment
} from './composeTabDraft'
import { ComposeEditor, ComposeFormatToolbar } from './ComposeEditor'
import { MANY_RECIPIENTS, SendConfirmDialog } from './ComposeDialogs'
import { composeSubmitErrorDetail } from './composeErrorText'
import {
  deleteDraftWithUndo,
  EMAIL_DRAFT_HIDE_SCOPE,
  putBackCompose,
  refreshDraftLists,
  restoreDeletedDraft,
  toastDraftSaved
} from './draftActions'
import { useComposeGuard, type ComposeGuardHandle } from './useComposeGuard'
import { buildComposeExtensions, type SlashActions } from './editor-extensions'
import { applyIfUnchanged, captureEditorDoc } from './editorGuard'
import { AttachmentTray } from './AttachmentTray'
import { MAX_ATTACHMENT_MB } from './attachmentLimits'
import { needsReattach, useComposeAttachments } from './useComposeAttachments'
import { isExternalAddress } from './externalAddress'
import { trackScheduledSend } from './pendingSends'
import {
  beginComposeWrite,
  composeWriteInFlight,
  hasLiveComposer,
  registerLiveComposer,
  showEmail,
  type ComposeWriteOutcome
} from './reopenCompose'
import { useComposeContext } from './useComposeContext'
import {
  fieldByLabel,
  readComposeFocus,
  useComposeInitialFocus,
  type ComposeFocusHint
} from './useComposeFocus'
import { useComposeRestoreSource, useComposeTabSnapshot } from './useComposeTabSnapshot'
import { useComposeMutations, type QueuedSend, type SavedDraft } from './useComposeMutations'
import { useRecipientUndo, type RecipientKey } from './useRecipientUndo'
import { ComposeActionHeader, ComposeHeaderFields, ComposeNoticeBar } from './ComposeHeaderFields'
import { userWrittenScope } from './rewriteScope'

/** Panel mode = UI ComposeMode + 草稿编辑态 + 写新邮件态。 */
export type PanelMode = ComposeMode | 'draft-edit' | 'new'

/** onClose 的可选关闭原因（dogfood 波3）—— 只有**对象消亡**的两种关闭带原因：
 *  draft-edit 删除草稿 / 发送成功（替换语义顺带删原稿）。EmailDetail 据此收掉
 *  对应标签；普通关闭（取消编辑 / 存后关闭）不带原因，标签保留。 */
export type ComposeCloseReason = 'sent' | 'deleted'

/** "name" <a@x>, b@y; c@z → ['a@x','b@y','c@z'] —— 草稿回填 to_addr/cc_addr 提纯。 */
function parseAddrList(raw?: string | null): string[] {
  return parseAddressList(raw).map((entry) => entry.email)
}

type Recipients = Record<RecipientKey, readonly string[]>

const RECIPIENT_KEYS: readonly RecipientKey[] = ['to', 'cc', 'bcc']

/** 把预填的收件人补进来，不分大小写；已经在任意一栏里的不重复加。 */
function mergeRecipients(current: Recipients, plan: DraftPlanResult): Recipients {
  const seen = new Set([...current.to, ...current.cc, ...current.bcc].map((v) => v.toLowerCase()))
  const merge = (field: 'to' | 'cc' | 'bcc'): string[] => {
    const added = (plan[field] ?? []).filter((v) => !seen.has(v.toLowerCase()))
    for (const v of added) seen.add(v.toLowerCase())
    return [...current[field], ...added]
  }
  return { to: merge('to'), cc: merge('cc'), bcc: merge('bcc') }
}

/** 去掉预填进来的，剩下的是用户自己加的。`added` 是之前换方式时就已经认定为用户加的。 */
function withoutPlanned(
  current: readonly string[],
  planned: readonly string[] = [],
  added: readonly string[] = []
): string[] {
  const auto = new Set(planned.map((v) => v.toLowerCase()))
  for (const v of added) auto.delete(v.toLowerCase())
  return current.filter((v) => !auto.has(v.toLowerCase()))
}

/** 引用必须恒定：每次渲染给一个新对象，编辑器会跟着重设一遍，可能打断输入法组字。 */
const EDITOR_PROPS: NonNullable<UseEditorOptions['editorProps']> = {
  handleDOMEvents: {
    // ⌘↩ 是发送。编辑器自己会把它当换行，而且抢在快捷键之前。
    keydown: (_view, evt) => matchesKeymap(evt, 'composeSend')
  }
}

interface Props {
  internalId: number
  mode: PanelMode
  /** 关闭回调。带 reason 的两种（'sent' / 'deleted'）= 对象消亡，EmailDetail 据此
   *  收标签；不带 reason = 普通关闭。既有 `() => void` 调用方（closeCompose 等）
   *  按参数可省略原样兼容。 */
  onClose: (reason?: ComposeCloseReason) => void
  /** 'column' (默认) = 占满 detail 列 (reply/forward/draft-edit overlay);
   *  'modal' = 居中模态卡片内 (写新邮件，外壳 ComposeNewModal 提供遮罩/卡框)。 */
  variant?: 'column' | 'modal'
  /** T6 离开守卫句柄出口 —— 外部关闭方 (新邮件浮窗 scrim·× / 标签关闭守卫) 持有此
   *  ref, 经 handle.attemptClose 走同一守卫 (有改动 → 先存成草稿再关)。 */
  guardRef?: React.MutableRefObject<ComposeGuardHandle | null>
  /** mode='new' 专用：预填收件人（通讯录「写邮件」入口）。 */
  initialTo?: readonly string[]
  /** mode='new' 专用：预填抄送（WP5「写邮件并抄送上级」）。 */
  initialCc?: readonly string[]
  /** mode='new' 专用：预填附件（资料库「用邮件发送」）。面板已经开着时再传一份新的，
   *  追加到现有附件后面。 */
  initialAttachments?: readonly ComposeTabDraftAttachment[]
  /** 08-27 标签工作区 —— 每标签 compose 现场快照（overlay 三模式 + draft-edit）。 */
  initialTabDraft?: ComposeTabDraft | null
  /** 信已经发出（进入排队）。面板可能已经卸载，所以带上是哪封、哪种方式。 */
  onSent?: (place: ComposePlace) => void
  /** 写下现场时调用，和写进标签的是同一份；null = 撰写结束，现场作废。 */
  onSnapshot?: (place: ComposePlace, snapshot: ComposeTabDraft | null) => void
}

/** 存草稿的时间：今天只写时分，不是今天的带上日期，免得昨天存的看着像今天。 */
function savedAtLabel(ms: number): string {
  const at = new Date(ms)
  const sameDay = at.toDateString() === new Date().toDateString()
  return sameDay
    ? at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : at.toLocaleString([], {
        month: 'numeric',
        day: 'numeric',
        hour: '2-digit',
        minute: '2-digit'
      })
}

/** Inner panel — keyed on (internalId, mode) by the caller so a mode switch
 *  remounts with a fresh editor + prefill instead of carrying stale state. */
export function ComposePanelInner(props: Props): React.ReactElement {
  // 换一份内容重新开始（丢弃恢复出来的内容、把撤销的内容放回来）= 整个重挂。
  const [epoch, setEpoch] = useState(0)
  const remount = useCallback(() => setEpoch((n) => n + 1), [])
  return (
    <ComposePanelBody
      key={epoch}
      {...props}
      initialTabDraft={epoch > 0 ? null : props.initialTabDraft}
      onRemount={remount}
    />
  )
}

function ComposePanelBody({
  internalId,
  mode,
  onClose,
  variant = 'column',
  guardRef,
  initialTo,
  initialCc,
  initialAttachments,
  initialTabDraft,
  onSent,
  onSnapshot,
  onRemount
}: Props & { onRemount: () => void }): React.ReactElement {
  const { t } = useTranslation()
  const mailApi = useMailApi()
  const isDraftEdit = mode === 'draft-edit'
  const isNew = mode === 'new'
  const wireMode: ComposeWireMode = isDraftEdit || isNew ? 'new' : mode
  const queryClient = useQueryClient()
  const context = useComposeContext()
  const place = useMemo<ComposePlace>(() => ({ mode, internalId }), [mode, internalId])
  const source = useComposeRestoreSource({
    place,
    prefilled:
      (initialTo?.length ?? 0) > 0 ||
      (initialCc?.length ?? 0) > 0 ||
      (initialAttachments?.length ?? 0) > 0,
    initialTabDraft
  })

  const [to, setTo] = useState<string[]>([])
  const [cc, setCc] = useState<string[]>([])
  const [bcc, setBcc] = useState<string[]>([])
  const [subject, setSubject] = useState('')
  // 草稿编辑保存成功后服务端删旧行、建新行，锚随之换新。非草稿编辑恒等于 internalId。
  const rowIdRef = useRef(internalId)
  const savedDraftIdRef = useRef<number | null>(null)
  const [lastSavedAt, setLastSavedAt] = useState<Date | null>(null)
  const [importance, setImportance] = useState<ComposeImportance>('normal')
  const [ccVisible, setCcVisible] = useState(false)
  const [bccVisible, setBccVisible] = useState(false)
  const [sendOpen, setSendOpen] = useState(false)
  const [planAttachments, setPlanAttachments] = useState(0)
  const [quoteHtml, setQuoteHtml] = useState('')
  // 回复时要对照原文写，引用默认展开；转发的引用就是要发出去的内容，收着。
  const [quoteOpen, setQuoteOpen] = useState(mode === 'reply' || mode === 'reply-all')
  const [preserveOriginal, setPreserveOriginal] = useState(false)
  const [lineHeightChoice, setLineHeightChoice] = useState('')
  const [splitQuote, setSplitQuote] = useState(false)
  const [libraryPickerOpen, setLibraryPickerOpen] = useState(false)
  const libraryPickerAvailable = desktopMacEnabled()

  // 有没有未保存的改动。ref 在改动的当下就更新，state 给渲染用。
  const [dirty, setDirty] = useState(false)
  const dirtyRef = useRef(false)
  const revisionRef = useRef(0)
  const noteEditRef = useRef<() => void>(() => {})
  const markDirty = useCallback(() => {
    revisionRef.current += 1
    dirtyRef.current = true
    setDirty(true)
    noteEditRef.current()
  }, [])
  const markClean = useCallback(() => {
    dirtyRef.current = false
    setDirty(false)
  }, [])
  const withDirty = useCallback(
    <T,>(setter: (value: T) => void) =>
      (value: T): void => {
        setter(value)
        markDirty()
      },
    [markDirty]
  )
  // 08-27 标签快照 —— 正文的最新 HTML 走 ref（editor 'update' 顺手记，不逼组件重渲）。
  const latestBodyHtmlRef = useRef<string | null>(null)
  // 程序写入正文（预填、恢复）也会触发编辑器的 update，不能算成用户的改动。
  const programmaticRef = useRef(false)
  const busyRef = useRef(false)

  const recipientsRef = useRef<Recipients>({ to, cc, bcc })
  useEffect(() => {
    recipientsRef.current = { to, cc, bcc }
  }, [to, cc, bcc])
  // @mention 选中联系人 → 不在任何收件人字段时自动加进 To (契约 D4)。
  const mentionPickRef = useRef<(contact: ContactSuggestion) => void>(() => {})

  // 斜杠菜单里的撰写动作（签名、附件、AI 改写等）。同样经 ref 间接层，处理器在下面定义后接上。
  const slashActionsRef = useRef<SlashActions>({ run: () => {}, available: () => false })

  // eslint-disable-next-line react-hooks/refs -- onMentionPick / slashActions 只在 suggestion 菜单事件里调用 (纯事件时序), buildComposeExtensions 构造期不调用它们; ref 间接层保证读到最新处理器。
  const [extensions] = useState(() =>
    buildComposeExtensions({
      onMentionPick: (contact) => mentionPickRef.current(contact),
      slashActions: {
        run: (id) => slashActionsRef.current.run(id),
        available: (id) => slashActionsRef.current.available(id)
      }
    })
  )
  const bodyLabel = t('compose.editor.bodyAria')
  const editorProps = useMemo(
    () => ({ ...EDITOR_PROPS, attributes: { role: 'textbox', 'aria-label': bodyLabel } }),
    [bodyLabel]
  )
  const editor = useEditor({
    extensions,
    content: '',
    immediatelyRender: false,
    editorProps
  })

  const composeLineHeightDefault = useAppearance((s) => s.composeLineHeight)
  const effectiveLineHeight = lineHeightChoice ? Number(lineHeightChoice) : composeLineHeightDefault

  const settingsQ = useQuery({
    queryKey: qk.settings.all(),
    queryFn: () => mailApi.settings.get(),
    staleTime: 60_000
  })
  const selfEmail = settingsQ.data?.userEmail ?? null
  const signature = settingsQ.data?.signature ?? null

  const planQ = useQuery<DraftPlanResult>({
    queryKey: qk.compose.planMode(internalId, mode),
    queryFn: () => mailApi.email.draftPlan({ internalId, mode: mode as ComposeMode }),
    enabled: internalId >= 0 && !isDraftEdit,
    staleTime: Infinity,
    retry: false
  })

  const draftQ = useQuery({
    queryKey: qk.compose.draftEdit(internalId),
    queryFn: async () => {
      const [detail, body] = await Promise.all([
        mailApi.email.get(internalId),
        mailApi.email.body(internalId, { format: 'html' })
      ])
      const rawHtml = body?.content ?? ''
      let html = rawHtml
      const draftAttachments = detail?.attachments ?? []
      if (
        rawHtml.length > 0 &&
        draftAttachments.length > 0 &&
        typeof mailApi.attachment?.readDataUrl === 'function'
      ) {
        // 草稿在库中把内联图存储成 attachments/{id}/{fname}；仅回复可编辑段需要
        // 回解成 data URL（否则 assessDraftHtml 判 preserve-only 且编辑器裂图），
        // 引用段保持原样交由 EmailBodyFrame 渲染。
        const { reply, quote } = splitQuoteHtml(rawHtml)
        const localSrcRe = new RegExp(`src=(["'])attachments/${internalId}/([^"']+)\\1`, 'gi')
        const matches = Array.from(reply.matchAll(localSrcRe))
        if (matches.length > 0) {
          const dataUrls = new Map<string, string>()
          await Promise.all(
            Array.from(new Set(matches.map((m) => m[2]!).filter(Boolean))).map(async (rawName) => {
              const lowerName = rawName.toLowerCase()
              const att = draftAttachments.find((a) => a.filename.toLowerCase() === lowerName)
              if (!att) return
              const dataUrl = await mailApi.attachment.readDataUrl(att.id).catch(() => null)
              if (dataUrl) dataUrls.set(lowerName, dataUrl)
            })
          )
          if (dataUrls.size > 0) {
            const rewrittenReply = reply.replace(
              localSrcRe,
              (whole, q: string, rawName: string) => {
                const hit = dataUrls.get(rawName.toLowerCase())
                return hit ? `src=${q}${hit}${q}` : whole
              }
            )
            html = quote !== null ? rewrittenReply + quote : rewrittenReply
          }
        }
      }
      let markdown = ''
      if (html.trim().length === 0) {
        const md = await mailApi.email.body(internalId, { format: 'markdown' }).catch(() => null)
        markdown = md?.content ?? ''
      }
      return { detail, html, markdown }
    },
    enabled: internalId >= 0 && isDraftEdit,
    staleTime: Infinity,
    retry: false
  })

  const detailQ = useQuery({
    queryKey: qk.email.detail(internalId),
    queryFn: () => mailApi.email.get(internalId),
    enabled: internalId >= 0 && !isDraftEdit && quoteOpen,
    staleTime: 60_000
  })
  const quoteAttachments =
    (isDraftEdit ? draftQ.data?.detail?.attachments : detailQ.data?.attachments) ?? []

  const attachments = useComposeAttachments({
    internalId,
    mode,
    initialTabDraft: source.restore?.draft,
    busyRef,
    markDirty
  })
  const { hydrateDraftAttachments, restoreSnapshotAttachments, remapMirrorAttachments } =
    attachments

  const setBodyHtml = useCallback(
    (html: string): void => {
      programmaticRef.current = true
      editor?.commands.setContent(html)
      programmaticRef.current = false
    },
    [editor]
  )

  // 一次性预填 (planApplied guard); editor.commands.setContent 是命令式副作用须留 effect。
  const [planApplied, setPlanApplied] = useState(false)
  // 预填到达前已经有内容（用户在输入，或恢复了当时没等到预填的内容）：合并，不覆盖。
  // 恢复的内容当时已经带着预填（complete）：收件人和主题以它为准，用户删掉的不再加回来。
  const [restoredAs, setRestoredAs] = useState<'partial' | 'complete' | null>(null)
  const awaitingRestore = source.restore?.draft.planPending === true && restoredAs === null
  const [planSuggestion, setPlanSuggestion] = useState<string | null>(null)
  /** 正文还是自动填入的 AI 建议，一个字没改。 */
  const [aiBody, setAiBody] = useState(false)
  /** AI 改写前的正文：提示条「恢复原文」用，用户再改动就清掉。 */
  const [rewriteBefore, setRewriteBefore] = useState<string | null>(null)
  /** AI 改写或重新起草的撤销提示：用户接着改正文就收起，免得撤销时把后来写的一起换掉（⌘Z 仍可逐步回退）。 */
  const rewriteUndoToastRef = useRef<number | null>(null)
  useEffect(() => {
    if (planApplied || !editor || awaitingRestore) return
    if (isDraftEdit) {
      const d = draftQ.data
      if (!d) return
      // eslint-disable-next-line react-hooks/set-state-in-effect -- 草稿数据落地时一次性回填表单 + editor.setContent 命令式副作用。React Compiler 迁移债。
      setTo(parseAddrList(d.detail?.to_addr))
      const ccArr = parseAddrList(d.detail?.cc_addr)
      setCc(ccArr)
      if (ccArr.length > 0) setCcVisible(true)
      setSubject(d.detail?.subject ?? '')
      setImportance(d.detail?.is_important ? 'high' : 'normal')
      const { reply, quote } = splitQuoteHtml(d.html)
      if (quote !== null) {
        setSplitQuote(true)
        const unwrapped = stripComposeLineHeightWrapper(reply)
        if (unwrapped.lineHeight !== null) setLineHeightChoice(String(unwrapped.lineHeight))
        const replyAssessment = assessDraftHtml(unwrapped.html)
        if (replyAssessment.compatibility === 'preserve-only') {
          setQuoteHtml(reply + quote)
          setPreserveOriginal(true)
        } else {
          setQuoteHtml(quote)
          if (replyAssessment.compatibility !== 'empty') {
            setBodyHtml(replyAssessment.html)
          }
        }
      } else {
        const unwrapped = stripComposeLineHeightWrapper(d.html)
        if (unwrapped.lineHeight !== null) setLineHeightChoice(String(unwrapped.lineHeight))
        const assessment = assessDraftHtml(unwrapped.html)
        if (
          assessment.compatibility === 'editable' ||
          assessment.compatibility === 'normalize-editable'
        ) {
          setBodyHtml(assessment.html)
        } else if (assessment.compatibility === 'preserve-only') {
          setQuoteHtml(d.html)
          setPreserveOriginal(true)
        } else if (d.markdown) {
          setBodyHtml(plaintextToHtml(d.markdown))
        }
      }
      if (d.detail?.attachments) {
        hydrateDraftAttachments(d.detail.attachments)
      }
      setPlanApplied(true)
      return
    }
    if (isNew) {
      if (initialTo && initialTo.length > 0) setTo([...initialTo])
      if (initialCc && initialCc.length > 0) {
        setCc([...initialCc])
        setCcVisible(true)
      }
      setPlanApplied(true)
      return
    }
    const plan = planQ.data
    if (!plan) return
    const editorHtml =
      mode === 'forward' || source.restore?.handoff?.bodyFinal ? '' : plan.reply_html || ''
    const fillBody = (): void => {
      setBodyHtml(editorHtml)
      setAiBody(true)
    }
    if (restoredAs === 'complete') {
      if (editorHtml && latestBodyHtmlRef.current === null) fillBody()
    } else if (revisionRef.current > 0 || restoredAs === 'partial') {
      const merged = mergeRecipients(recipientsRef.current, plan)
      setTo([...merged.to])
      setCc([...merged.cc])
      setBcc([...merged.bcc])
      setSubject((prev) => prev || (plan.subject ?? ''))
      if (editorHtml && !editor.isEmpty) setPlanSuggestion(editorHtml)
      else if (editorHtml) fillBody()
    } else {
      setTo(plan.to ?? [])
      setCc(plan.cc ?? [])
      setBcc(plan.bcc ?? [])
      setSubject(plan.subject ?? '')
      if (editorHtml) fillBody()
    }
    if ((plan.cc ?? []).length > 0) setCcVisible(true)
    if ((plan.bcc ?? []).length > 0) setBccVisible(true)
    setPlanAttachments(plan.attachments ?? 0)
    setQuoteHtml(plan.quote_html || plan.forward_intro_html || '')
    setPlanApplied(true)
  }, [
    planApplied,
    awaitingRestore,
    restoredAs,
    setBodyHtml,
    isDraftEdit,
    isNew,
    initialTo,
    initialCc,
    draftQ.data,
    planQ.data,
    editor,
    mode,
    source,
    hydrateDraftAttachments
  ])

  // 预填失败也算就绪：用户照着提示自己写，写的内容同样要保存、要能发出。
  const formReady = planApplied || (isOverlayMode(mode) && planQ.isError)

  useEffect(() => {
    if (!editor) return
    const onUpdate = (): void => {
      if (programmaticRef.current) return
      latestBodyHtmlRef.current = editor.getHTML()
      setAiBody(false)
      setRewriteBefore(null)
      if (rewriteUndoToastRef.current !== null) {
        useToastStore.getState().dismiss(rewriteUndoToastRef.current)
        rewriteUndoToastRef.current = null
      }
      markDirty()
    }
    editor.on('update', onUpdate)
    return () => {
      editor.off('update', onUpdate)
    }
  }, [editor, markDirty])

  const [recovery, setRecovery] = useState<'full' | 'trimmed' | null>(null)
  const [sendUnknown, setSendUnknown] = useState(false)
  // 预填附件不算改动：和预填收件人一样，什么都没写就关掉不留草稿。
  const appliedAttachmentsRef = useRef<readonly ComposeTabDraftAttachment[] | null>(null)
  const attachList = attachments.attachList
  useEffect(() => {
    if (!isNew || !planApplied || !initialAttachments) return
    if (appliedAttachmentsRef.current === initialAttachments) return
    appliedAttachmentsRef.current = initialAttachments
    // 同一个文件再送一次不重复附上（同资料库选择器的判据）。
    const fresh = initialAttachments.filter(
      (a) =>
        !attachList.some(
          (c) =>
            (a.libraryFileId !== undefined && c.libraryFileId === a.libraryFileId) ||
            (a.attachmentId !== undefined && c.attachmentId === a.attachmentId)
        )
    )
    if (fresh.length > 0) restoreSnapshotAttachments(fresh, { keepExisting: true })
  }, [isNew, planApplied, initialAttachments, attachList, restoreSnapshotAttachments])

  const handleRestore = useCallback(
    ({ draft: snap, from }: ComposeRestore) => {
      setTo([...snap.to])
      setCc([...snap.cc])
      setBcc([...snap.bcc])
      setSubject(snap.subject)
      setImportance(snap.importance)
      if (snap.cc.length > 0 || snap.ccVisible) setCcVisible(true)
      if (snap.bcc.length > 0 || snap.bccVisible) setBccVisible(true)
      if (snap.lineHeightChoice !== '') setLineHeightChoice(snap.lineHeightChoice)
      if (snap.attachments.length > 0 || isDraftEdit) {
        restoreSnapshotAttachments(snap.attachments, {
          keepExisting: !snap.fwdHydrated,
          savedAtMs: snap.savedAtMs
        })
      }
      if (isDraftEdit && typeof snap.draftRowId === 'number') rowIdRef.current = snap.draftRowId
      if (typeof snap.lastSavedAtMs === 'number') setLastSavedAt(new Date(snap.lastSavedAtMs))
      if (snap.savedDraftId !== undefined) savedDraftIdRef.current = snap.savedDraftId
      if (snap.bodyHtml !== null) {
        setBodyHtml(snap.bodyHtml)
        latestBodyHtmlRef.current = snap.bodyHtml
      }
      setRestoredAs(snap.planPending ? 'partial' : 'complete')
      if (snap.dirty) {
        dirtyRef.current = true
        setDirty(true)
      }
      if (snap.sendUnknown) setSendUnknown(true)
      if (from === 'slot') setRecovery(snap.trimmed ? 'trimmed' : 'full')
    },
    [isDraftEdit, restoreSnapshotAttachments, setBodyHtml]
  )

  const {
    restored,
    hasPendingRestore,
    getSnapshot,
    noteEdit,
    endSession,
    moveToSavedRow,
    noteSaved
  } = useComposeTabSnapshot({
    place,
    source,
    editor,
    planApplied,
    formReady,
    initialTabDraft,
    to,
    cc,
    bcc,
    subject,
    importance,
    ccVisible,
    bccVisible,
    lineHeightChoice,
    attachList: attachments.attachList,
    fwdAttachState: attachments.fwdAttachState,
    dirty,
    dirtyRef,
    rowIdRef,
    savedDraftIdRef,
    lastSavedAt,
    sendUnknown,
    latestBodyHtmlRef,
    onRestore: handleRestore,
    onSnapshot: onSnapshot && ((snapshot) => onSnapshot(place, snapshot))
  })
  useEffect(() => {
    noteEditRef.current = noteEdit
  }, [noteEdit])

  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  // 还没放回表单的内容也算未保存：这时关闭同样不能丢。
  const hasUnsaved = useCallback(
    (): boolean => dirtyRef.current || hasPendingRestore(),
    [hasPendingRestore]
  )
  const switchModeRef = useRef<(next: ComposeMode) => void>(() => {})
  useEffect(
    () =>
      registerLiveComposer(place, {
        isDirty: hasUnsaved,
        remount: onRemount,
        switchMode: (next) => switchModeRef.current(next)
      }),
    [place, hasUnsaved, onRemount]
  )

  const panelRef = useRef<HTMLElement>(null)
  /** 顺着列表翻到的草稿，或因此自动重开的回复，用户还没碰过。 */
  const isPassingBy = useCallback(
    (): boolean =>
      isDraftEdit ? useActiveEmail.getState().walked : useComposeStore.getState().passingBy,
    [isDraftEdit]
  )
  /** 焦点进了面板：用户接着写这封了。 */
  const takeOver = (): void => {
    if (isNew || !isPassingBy()) return
    if (isDraftEdit) useActiveEmail.setState({ walked: false })
    else useComposeStore.setState({ passingBy: false })
  }
  useEffect(() => {
    if (!isDraftEdit) return
    return registerDraftEditor(
      (walking) =>
        (hasUnsaved() && !(walking && isPassingBy())) ||
        panelRef.current?.contains(document.activeElement) === true
    )
  }, [isDraftEdit, hasUnsaved, isPassingBy])

  /** 发送或存草稿期间用户去了别处、面板已经卸载：指向还留着的话，回来会看到一张空的回复。 */
  const closeAbandoned = useCallback((): void => {
    const current = useComposeStore.getState()
    if (
      current.open &&
      current.internalId === internalId &&
      current.mode === mode &&
      !hasLiveComposer(place)
    ) {
      current.closeCompose()
    }
  }, [internalId, mode, place])

  useComposeInitialFocus({
    panelRef,
    editor,
    ready:
      (formReady && restored) ||
      // 转发先填收件人，不用等引用内容。
      (mode === 'forward' && source.restore === null),
    hint: source.restore?.handoff,
    fallback: () => {
      if (isNew) return null
      // 不抢焦点，否则接着按 J 会打进正文。
      if (isPassingBy()) return null
      if (mode === 'forward' && recipientsRef.current.to.length === 0) {
        return { field: t('compose.to') }
      }
      return { body: isDraftEdit || latestBodyHtmlRef.current !== null ? 'end' : 'start' }
    }
  })

  const getSanitizedHtml = useCallback((): string => {
    const body = serializeEmailComposerHtml(editor?.getHTML() ?? '', {
      lineHeight: effectiveLineHeight
    })
    const quote = quoteHtml ? sanitizeEmailHtml(quoteHtml) : ''
    return body + quote
  }, [editor, quoteHtml, effectiveLineHeight])

  const insertSignature = useCallback(() => {
    if (!editor || !signature) return
    const html = /[<>]/.test(signature) ? signature : signature.replace(/\n/g, '<br>')
    editor.chain().focus().insertContent(html).run()
  }, [editor, signature])

  // 让 AI 按这封邮件重新分析、重新起草回复，换掉正文。原来的正文可以撤销回来（⌘Z 也行）。
  const [redrafting, setRedrafting] = useState(false)
  /** 起草期间用户改过正文，新起草的回复没有替换，等用户决定换掉还是插到末尾。 */
  const [redraftLate, setRedraftLate] = useState<string | null>(null)
  const canRedraft = (mode === 'reply' || mode === 'reply-all') && editor !== null && formReady
  const applyRedraft = (html: string): void => {
    if (editor === null || editor.isDestroyed) return
    const before = editor.getHTML()
    editor.chain().focus().setContent(html, { emitUpdate: true }).run()
    setAiBody(true)
    rewriteUndoToastRef.current = offerUndo({
      title: t('compose.aiRedraftDone'),
      undo: () => {
        if (!editor.isDestroyed)
          editor.chain().focus().setContent(before, { emitUpdate: true }).run()
      }
    })
  }
  const redraft = async (): Promise<void> => {
    if (!canRedraft || redrafting || editor === null) return
    setRedrafting(true)
    setRedraftLate(null)
    const docAtStart = captureEditorDoc(editor)
    try {
      await mailApi.llm.run(internalId, { force: true })
      // 其他回复方式备好的内容是按旧建议生成的；详情里的 AI 卡片也要换成新的分析。
      queryClient.removeQueries({ queryKey: qk.compose.plan(internalId), type: 'inactive' })
      void queryClient.invalidateQueries({ queryKey: qk.email.ai(internalId) })
      const plan = await queryClient.fetchQuery({
        queryKey: qk.compose.planMode(internalId, mode),
        queryFn: () => mailApi.email.draftPlan({ internalId, mode: mode as ComposeMode }),
        staleTime: 0
      })
      if (!mountedRef.current || editor.isDestroyed) return
      const html = plan.reply_html ?? ''
      if (html === '') {
        toastInfo(t('compose.aiRedraftEmpty'))
        return
      }
      // 等待期间用户接着写了：不整段换掉，让用户选。
      applyIfUnchanged(
        editor,
        docAtStart,
        () => applyRedraft(html),
        () => setRedraftLate(html)
      )
    } catch (err) {
      toastFailure({
        title: t('compose.aiRedraftFail'),
        error: err,
        t,
        detail:
          asWriteError(err).code === 'E_NOT_FOUND' ? t('toolbarToast.llmFailNotSynced') : undefined
      })
    } finally {
      if (mountedRef.current) setRedrafting(false)
    }
  }

  // AI 改写：选中了文字只改选中的部分，没选中就改整封正文（引用的原文不在编辑器里）。编辑器里
  // ⌘Z 能回退，撤销提示和提示条也能换回原文。
  const [rewriting, setRewriting] = useState(false)
  const canRewrite = editor !== null && formReady
  // 整封改写只改用户自己写的部分（见 rewriteScope）；这里跟着选区和正文实时算菜单该怎么显示。
  const [rewriteView, setRewriteView] = useState({ selection: false, rich: false })
  useEffect(() => {
    if (!editor) return
    const sync = (): void => {
      const selection = !editor.state.selection.empty
      const rich = !selection && userWrittenScope(editor.state.doc, signature).rich
      setRewriteView((prev) =>
        prev.selection === selection && prev.rich === rich ? prev : { selection, rich }
      )
    }
    sync()
    editor.on('transaction', sync)
    return () => {
      editor.off('transaction', sync)
    }
  }, [editor, signature])
  // 远程 web 版没有改写服务。
  const rewriteBlocked = !caps.aiRewrite
    ? t('compose.aiRewrite.unsupported')
    : rewriteView.rich
      ? t('compose.aiRewrite.richBlocked')
      : null
  const rewrite = async (instruction: ComposeRewriteInstruction): Promise<void> => {
    if (!canRewrite || rewriting || editor === null) return
    const { from, to, empty: whole } = editor.state.selection
    const scope = whole ? userWrittenScope(editor.state.doc, signature) : null
    if (scope?.rich) {
      toastInfo(t('compose.aiRewrite.richBlocked'))
      return
    }
    const text = scope
      ? getTextBetween(
          editor.state.doc,
          { from: 0, to: scope.end },
          {
            blockSeparator: '\n\n',
            textSerializers: getTextSerializersFromSchema(editor.schema)
          }
        )
      : editor.state.doc.textBetween(from, to, '\n\n')
    if (text.trim() === '') {
      toastInfo(t('compose.aiRewrite.empty'))
      return
    }
    const docAtStart = captureEditorDoc(editor)
    setRewriting(true)
    try {
      const result = await mailApi.email.aiRewrite(text, instruction)
      if (!mountedRef.current || editor.isDestroyed) return
      if (result.error !== undefined) {
        toastFailure({
          title: t('compose.aiRewrite.failed'),
          error: Object.assign(new Error(result.message ?? result.error), { code: result.error }),
          t,
          detail:
            result.error === 'E_NO_LLM_KEY'
              ? t('compose.aiRewrite.noKey')
              : result.error === 'E_UNSUPPORTED'
                ? t('compose.aiRewrite.unsupported')
                : result.error === 'E_NO_OUTPUT' || result.error === 'E_TRUNCATED'
                  ? t('compose.aiRewrite.noOutput')
                  : undefined
        })
        return
      }
      // 等结果期间用户又改了正文：原来的位置已经对不上，不替换。
      applyIfUnchanged(
        editor,
        docAtStart,
        () => {
          const before = editor.getHTML()
          // 单独成一步：⌘Z 只退回这次改写，不连带之前刚打的字。
          const chain = editor
            .chain()
            .focus()
            .command(({ tr }) => {
              closeHistory(tr)
              return true
            })
          if (scope && scope.end === editor.state.doc.content.size)
            chain.setContent(plaintextToHtml(result.text), { emitUpdate: true }).run()
          else if (scope)
            chain.insertContentAt({ from: 0, to: scope.end }, plaintextToHtml(result.text)).run()
          else if (result.text.includes('\n'))
            chain.insertContentAt({ from, to }, plaintextToHtml(result.text)).run()
          else chain.insertContentAt({ from, to }, { type: 'text', text: result.text }).run()
          setRewriteBefore(before)
          rewriteUndoToastRef.current = offerUndo({
            title: t(whole ? 'compose.aiRewrite.doneBody' : 'compose.aiRewrite.doneSelection'),
            undo: () => {
              if (!editor.isDestroyed)
                editor.chain().focus().setContent(before, { emitUpdate: true }).run()
            }
          })
        },
        () => toastInfo(t('compose.aiRewrite.changed'))
      )
    } finally {
      if (mountedRef.current) setRewriting(false)
    }
  }

  /** 用户离开又回到这一封，而上一个面板的发送或保存还没返回：等它的结果。 */
  const [awaiting, setAwaiting] = useState(() => composeWriteInFlight(place))
  useEffect(() => {
    if (awaiting === null) return
    let live = true
    void awaiting.then((outcome) => {
      if (!live) return
      setAwaiting(null)
      if (outcome === 'kept') return
      endSession()
      markClean()
      onClose(isDraftEdit ? 'sent' : undefined)
    })
    return () => {
      live = false
    }
  }, [awaiting, endSession, markClean, onClose, isDraftEdit])

  const beginWrite = (): ((outcome: ComposeWriteOutcome) => void) =>
    beginComposeWrite(isDraftEdit ? { mode, internalId: rowIdRef.current } : place)
  const finishSendRef = useRef<((outcome: ComposeWriteOutcome) => void) | null>(null)

  const handleQueued = useCallback(
    ({ scheduled, payload, snapshot }: QueuedSend) => {
      const draftRowId = isDraftEdit ? rowIdRef.current : savedDraftIdRef.current
      // 这封草稿发出去了，再按回复不能接着写它。
      if (draftRowId !== null) forgetSavedReplyRow(draftRowId)
      endSession()
      markClean()
      setSendOpen(false)
      if (snapshot !== null) {
        trackScheduledSend(scheduled, {
          place: isDraftEdit ? { mode, internalId: rowIdRef.current } : place,
          // 草稿编辑没有改动时，草稿行里就是这份内容；其余的只剩这一份，放回后要当成没保存。
          snapshot: isDraftEdit ? snapshot : { ...snapshot, dirty: true },
          payload,
          draftRowId,
          ctx: context
        })
      }
      // 排队期间用户已经去了别处：onClose 会关掉他现在看着的东西。
      if (mountedRef.current) onClose(isDraftEdit ? 'sent' : undefined)
      else closeAbandoned()
      onSent?.(place)
      finishSendRef.current?.('gone')
    },
    [isDraftEdit, mode, place, context, endSession, markClean, onClose, closeAbandoned, onSent]
  )

  /** 正在为关闭而保存。记下按下关闭时的焦点：存的过程中表单不可操作，焦点会掉。 */
  const closeSavingRef = useRef<ComposeFocusHint | null>(null)

  const { savePending, sendPending, send, saveDraftAsync, buildPayload } = useComposeMutations({
    internalId,
    mode,
    wireMode,
    isDraftEdit,
    rowIdRef,
    savedDraftIdRef,
    revisionRef,
    to,
    cc,
    bcc,
    subject,
    importance,
    getSanitizedHtml,
    attachList: attachments.attachList,
    inlineRefs: attachments.inlineRefs,
    fwdAttachState: attachments.fwdAttachState,
    readFocus: () => closeSavingRef.current ?? readComposeFocus(panelRef.current, editor),
    getSnapshot,
    markClean,
    setLastSavedAt,
    remapMirrorAttachments,
    moveToSavedRow,
    onQueued: handleQueued,
    onSendFailed: () => {
      setSendOpen(false)
      finishSendRef.current?.('kept')
    }
  })
  const startSend = (): void => {
    finishSendRef.current = beginWrite()
    send()
  }

  const { collapse, addMentioned, justAdded } = useRecipientUndo({
    recipientsRef,
    update: useCallback((field, next) => {
      const setters = { to: setTo, cc: setCc, bcc: setBcc }
      setters[field](next)
    }, []),
    setVisible: useCallback((field, visible) => {
      if (field === 'cc') setCcVisible(visible)
      else setBccVisible(visible)
    }, []),
    markDirty,
    sending: sendPending
  })
  useEffect(() => {
    mentionPickRef.current = addMentioned
  }, [addMentioned])

  const saveRef = useRef(saveDraftAsync)
  useEffect(() => {
    saveRef.current = saveDraftAsync
  })

  /** 回复存成了草稿：之后再对这封邮件按同一种回复，接着写这一封。 */
  const rememberSaved = (saved: SavedDraft): void => {
    if (!isOverlayMode(mode) || saved.rowId === null) return
    const snapshot = getSnapshot()
    if (snapshot === null) return
    const { attachmentIds } = saved
    rememberSavedReply(place, saved.rowId, {
      ...snapshot,
      attachments: snapshot.attachments.map((a) =>
        a.stageId !== undefined && attachmentIds[a.filename] !== undefined
          ? { filename: a.filename, size: a.size, attachmentId: attachmentIds[a.filename] }
          : a
      ),
      dirty: !saved.clean,
      savedDraftId: saved.rowId,
      lastSavedAtMs: Date.now()
    })
  }

  // 预填或恢复的内容还在路上就要关：等它落进表单再存，否则存下的草稿是残缺的。
  // 草稿读不出来时等不到，得到 false。
  const readyWaitersRef = useRef<Array<(ready: boolean) => void>>([])
  const settled = formReady && restored && attachments.fwdAttachState !== 'pending'
  const draftUnreadable = isDraftEdit && !settled && draftQ.isError
  useEffect(() => {
    if (!settled && !draftUnreadable) return
    for (const resolve of readyWaitersRef.current.splice(0)) resolve(settled)
  }, [settled, draftUnreadable])

  const failedUploads = attachments.attachList.filter((a) => a.status === 'error').length
  const uploading = attachments.attachList.filter((a) => a.status === 'uploading').length

  /** 各收件人框里还没变成收件人的文字。 */
  const typingRef = useRef<Record<RecipientKey, string>>({ to: '', cc: '', bcc: '' })
  /** 上面这些文字不会进草稿，保存和关闭时说一声；没有就是 undefined。 */
  const typingNotSaved = (): string | undefined => {
    const text = RECIPIENT_KEYS.map((field) => typingRef.current[field])
      .filter(Boolean)
      .join(' / ')
    return text === '' ? undefined : t('compose.toast.recipientNotSaved', { text })
  }
  const closeClean = (): void => {
    endSession()
    const note = typingNotSaved()
    if (note !== undefined) toastInfo(note)
  }

  const saveBeforeClose = async (): Promise<(() => void) | null> => {
    if (sendPending) return null
    if (awaiting !== null) {
      toastInfo(t('compose.sendBlocked.busy'))
      return null
    }
    if (attachments.uploadsPending) {
      toastInfo(t('compose.toast.closeWhileUploading'))
      return null
    }
    const blank =
      isNew &&
      settled &&
      to.length + cc.length + bcc.length + attachments.readyAttachments.length === 0 &&
      subject.trim() === '' &&
      editor?.isEmpty === true
    if (blank) return closeClean
    const typingNote = typingNotSaved()
    closeSavingRef.current = readComposeFocus(panelRef.current, editor)
    if (!settled) {
      const ready =
        !draftUnreadable &&
        (await new Promise<boolean>((resolve) => readyWaitersRef.current.push(resolve)))
      // 没保存的改动留在原处，下次打开这封草稿时再放回。
      if (!ready) return () => {}
    }
    // 前面还有一次没返回的保存（顶部「保存草稿」）：先等它，之后的改动才好接着存。
    let earlier: SavedDraft | null = null
    if (savePending) {
      try {
        earlier = await saveRef.current()
      } catch {
        // 失败原因由那次保存自己提示，留在撰写里。
        return null
      } finally {
        closeSavingRef.current = null
      }
    }
    closeSavingRef.current = null
    // 不等邮件服务器：面板马上关，草稿在后台存。卸载时内容会写进本地恢复槽，存好才清掉，
    // 所以存不成也不会丢，提示里可以重新打开。
    const snapshot = getSnapshot()
    const reopenPlace: ComposePlace = isDraftEdit ? { mode, internalId: rowIdRef.current } : place
    const finishWrite = beginWrite()
    // 等的那次已经存下了全部内容：不用再存一次。
    const saving =
      earlier?.clean === true ? Promise.resolve(earlier) : saveRef.current({ quiet: true })
    void saving.then(
      (saved) => {
        saved.retarget(false)
        rememberSaved(saved)
        endSession()
        toastDraftSaved(
          {
            title: t('compose.toast.savedAsDraft'),
            detail:
              [
                failedUploads > 0
                  ? t('compose.toast.failedAttachmentsNotSaved', { n: failedUploads })
                  : undefined,
                typingNote
              ]
                .filter(Boolean)
                .join(' · ') || undefined,
            rowId: saved.rowId,
            subject: snapshot?.subject ?? subject,
            discardable: !isDraftEdit
          },
          context
        )
        void refreshDraftLists(context)
        if (!mountedRef.current) closeAbandoned()
        // 编辑中的草稿存完还在，只是换了一行。
        finishWrite(isDraftEdit ? 'kept' : 'gone')
      },
      (error: unknown) => {
        finishWrite('kept')
        // 前一次存成了，旧行已经删掉：标签要指过去。
        if (earlier !== null) {
          earlier.retarget(false)
          void refreshDraftLists(context)
        }
        toastFailure({
          title: t('compose.toast.draftFailGeneric'),
          error,
          t,
          detail: composeSubmitErrorDetail(error, t),
          action:
            snapshot === null
              ? undefined
              : {
                  label: t('compose.toast.reopen'),
                  onClick: () =>
                    putBackCompose({
                      place: reopenPlace,
                      snapshot: { ...snapshot, dirty: true },
                      payload: null,
                      ctx: context
                    })
                }
        })
      }
    )
    return () => {}
  }

  const {
    attemptClose,
    saveAndClose,
    handle: guardHandle,
    closing
  } = useComposeGuard({ isDirty: hasUnsaved, saveBeforeClose, onCleanClose: closeClean })

  const busy = savePending || sendPending || closing || awaiting !== null

  useEffect(() => {
    slashActionsRef.current = {
      available: (id) => {
        if (busy) return false
        if (id === 'signature') return !!signature
        if (id === 'attach') return true
        if (id === 'library') return libraryPickerAvailable
        return canRewrite && caps.aiRewrite && !rewriting
      },
      run: (id) => {
        if (id === 'signature') insertSignature()
        else if (id === 'attach') attachments.fileInputRef.current?.click()
        else if (id === 'library') setLibraryPickerOpen(true)
        else {
          // 没选中文字时改光标所在这一段；这一段是空的就照旧改整封正文。
          if (editor !== null && editor.state.selection.empty) {
            const { $from } = editor.state.selection
            if ($from.parent.textContent.trim() !== '') {
              editor.commands.setTextSelection({ from: $from.start(), to: $from.end() })
            }
          }
          void rewrite(id)
        }
      }
    }
  })

  // 这封邮件另有一封存过的回复草稿（方式不同，或者那封后来在草稿箱里改过）：提示可以接着写。
  const [savedOther, setSavedOther] = useState(() =>
    isOverlayMode(mode)
      ? (savedRepliesFor(internalId).find(
          (saved) => saved.rowId !== source.restore?.draft.savedDraftId
        ) ?? null)
      : null
  )
  const savedOtherQ = useQuery({
    queryKey: qk.email.detail(savedOther?.rowId ?? -1),
    queryFn: () => mailApi.email.get(savedOther!.rowId),
    enabled: savedOther !== null,
    staleTime: 30_000
  })
  const hiddenDrafts = useDeferredHidden(EMAIL_DRAFT_HIDE_SCOPE)
  const savedOtherAlive =
    savedOtherQ.data !== undefined &&
    savedOtherQ.data !== null &&
    isDraftsMailbox(savedOtherQ.data.mailbox)
  // 正等着删除的那封不提示；撤销删除后提示回来。
  const offerSavedOther =
    savedOther !== null && savedOtherAlive && !hiddenDrafts.has(String(savedOther.rowId))
  useEffect(() => {
    // 那封草稿已经不在草稿箱里了（发出、删掉）。
    if (savedOther !== null && savedOtherQ.isSuccess && !savedOtherAlive) {
      forgetSavedReply({ mode: savedOther.mode, internalId })
    }
  }, [savedOther, savedOtherQ.isSuccess, savedOtherAlive, internalId])
  const continueSaved = (): void => {
    if (savedOther === null) return
    const { mode: savedMode, rowId, draft } = savedOther
    attemptClose(() => {
      if (draft === null || !isOverlayMode(savedMode)) {
        onClose()
        showEmail(rowId, savedOtherQ.data?.subject ?? '', context)
        return
      }
      stashComposeHandoff(
        { mode: savedMode, internalId },
        {
          draft: { ...draft, mode: savedMode, savedDraftId: rowId },
          focusBody: true
        }
      )
      if (savedMode === mode) onRemount()
      else useComposeStore.getState().openCompose(internalId, savedMode)
    })
  }
  useEffect(() => {
    busyRef.current = busy
  }, [busy])

  useEffect(() => {
    if (!guardRef) return
    guardRef.current = guardHandle
    return () => {
      if (guardRef) guardRef.current = null
    }
  }, [guardRef, guardHandle])

  const planLoading = isOverlayMode(mode) && planQ.isPending
  const draftLoading = isDraftEdit && !planApplied
  // 表单里的内容随时会被整份换掉，或正在存 / 发，这时的输入留不住。
  const locked =
    sendPending ||
    awaiting !== null ||
    draftLoading ||
    (isOverlayMode(mode) && source.restore !== null && !restored)

  // 空收件人不禁用按钮：点「发送」时说明原因。回复 / 回复全部也必须有收件人——
  // to 为空时服务端会改回推导收件人（回复 = 原发件人，并丢掉用户填的抄送）。
  const blockReason = (action: 'send' | 'save'): string | null => {
    if (busy) return t('compose.sendBlocked.busy')
    if (action === 'send' ? !formReady : draftLoading) {
      return t(draftQ.isError ? 'compose.draftLoadError' : 'compose.sendBlocked.loading')
    }
    if (uploading > 0) {
      return t(
        action === 'send' ? 'compose.sendBlocked.uploading' : 'compose.saveBlocked.uploading',
        {
          n: uploading
        }
      )
    }
    if (attachments.fwdAttachBlocked) {
      return t(
        attachments.fwdAttachState === 'error'
          ? 'compose.toast.forwardAttachLoadFail'
          : 'compose.sendBlocked.fwdAttach'
      )
    }
    if (attachments.overLimit) {
      return t('compose.sendBlocked.tooLarge', { max: MAX_ATTACHMENT_MB })
    }
    // 传失败的附件不会存进草稿。发送另有确认框说明。
    if (action === 'save' && failedUploads > 0) {
      return t('compose.saveBlocked.uploadFailed', { n: failedUploads })
    }
    return null
  }
  const sendBlocked = blockReason('send')
  const saveBlocked = blockReason('save')
  /** 这个面板自己正在存或发时，按钮上已经有进度，不用再说。 */
  const explainBlocked = (reason: string): void => {
    if (!busy || awaiting !== null) toastInfo(reason)
  }

  /** text = 没写完的那段；null = 一个收件人都没填。 */
  const [recipientError, setRecipientError] = useState<{
    field: RecipientKey
    text: string | null
  } | null>(null)
  const handleTyping = useCallback((field: RecipientKey, text: string): void => {
    typingRef.current[field] = text.trim()
    setRecipientError((prev) => (prev?.field === field ? null : prev))
  }, [])
  const rejectRecipient = (field: RecipientKey, text: string | null): void => {
    setRecipientError({ field, text })
    if (panelRef.current) fieldByLabel(panelRef.current, t(`compose.${field}`))?.focus()
  }

  const handleSendClick = (): void => {
    if (sendBlocked !== null) {
      explainBlocked(sendBlocked)
      return
    }
    const unfinished = RECIPIENT_KEYS.find((field) => typingRef.current[field] !== '')
    if (unfinished !== undefined) {
      rejectRecipient(unfinished, typingRef.current[unfinished])
      return
    }
    const recipients = [...to, ...cc, ...bcc]
    // 新邮件和草稿可以只有抄送或密送。回复、转发的「收件人」一栏不能空：回复时服务端会
    // 改发给原发件人，转发则发不出去。
    if (recipients.length === 0 || (isOverlayMode(mode) && to.length === 0)) {
      rejectRecipient('to', null)
      return
    }
    const risky =
      recipients.length > MANY_RECIPIENTS ||
      recipients.some((addr) => isExternalAddress(addr)) ||
      failedUploads > 0
    if (risky) setSendOpen(true)
    else startSend()
  }

  /** 顶部按钮：存草稿并关闭。草稿编辑没有改动时草稿箱里就是这份内容，直接关。 */
  const handleSaveDraftClose = (): void => {
    if (saveBlocked !== null) {
      explainBlocked(saveBlocked)
      return
    }
    if (isDraftEdit && !hasUnsaved()) attemptClose(onClose)
    else saveAndClose(onClose)
  }

  /** ⌘S：存完留在原处接着写。 */
  const handleSaveDraft = (): void => {
    if (saveBlocked !== null) {
      explainBlocked(saveBlocked)
      return
    }
    const finishWrite = beginWrite()
    const typingNote = typingNotSaved()
    let outcome: ComposeWriteOutcome = 'kept'
    saveDraftAsync()
      .then(
        (saved) => {
          // 存的同时又按了关闭：换标签和提示都由关闭那边接着做。
          if (closeSavingRef.current !== null) return
          rememberSaved(saved)
          if (!mountedRef.current && !isDraftEdit && saved.clean) {
            // 存的时候用户去了别处：内容都在草稿里了，回来不要再看到一张没存过的回复。
            endSession()
            closeAbandoned()
            outcome = 'gone'
          } else {
            if (!isDraftEdit) noteSaved()
            toastSuccess(t('compose.toast.draftOk'), typingNote)
          }
          saved.retarget(true)
          void refreshDraftLists(context)
        },
        () => {}
      )
      .finally(() => finishWrite(outcome))
  }

  const handleDeleteDraft = (): void => {
    const rowId = rowIdRef.current
    // 草稿还没读出来时表单是空的，撤销后不能拿它盖住真正的草稿。
    const snapshot = settled ? getSnapshot() : (source.restore?.draft ?? null)
    endSession()
    markClean()
    onClose('deleted')
    deleteDraftWithUndo(rowId, context, () => restoreDeletedDraft(rowId, snapshot, context))
  }

  /** 丢弃没保存的内容，8 秒内可撤销。`leave` 负责关掉或重新开始。 */
  const discardChanges = (leave: () => void): void => {
    const current = getSnapshot()
    // 内容还没放回表单时，表单是空的。
    const snapshot = current ?? source.restore?.draft ?? null
    let payload: ComposeDraftOpts | null = null
    if (current !== null) {
      try {
        payload = buildPayload()
      } catch {
        // 转发的原附件没加载出来，拼不出能存的草稿；撤销时仍可以放回撰写窗口。
      }
    }
    endSession()
    markClean()
    leave()
    if (snapshot === null) return
    offerUndo({
      title: t('compose.toast.discarded'),
      undo: () => putBackCompose({ place, snapshot, payload, ctx: context }, t('undo.done')),
      undoneTitle: false
    })
  }

  const handleDiscard = (): void => {
    if (isDraftEdit) handleDeleteDraft()
    else if (hasUnsaved()) discardChanges(onClose)
    else {
      endSession()
      onClose()
    }
  }

  /** 换方式后焦点放回哪里。从方式菜单换时焦点在菜单上，按正文里上次的位置算。 */
  const readSwitchFocus = (): ComposeFocusHint => {
    const hint = readComposeFocus(panelRef.current, editor)
    const active = document.activeElement
    if (hint.focusBody !== false || (isEditableTarget(active) && !isInsideOverlay(active))) {
      return hint
    }
    const selection = editor?.state.selection
    return {
      focusBody: true,
      ...(selection ? { bodySelection: { from: selection.from, to: selection.to } } : {})
    }
  }

  /** 换一种回复方式：写好的内容带过去，自动填的收件人和主题换成新方式的。 */
  const switchMode = (next: ComposeMode): void => {
    if (!isOverlayMode(mode) || next === mode || busy) return
    if (source.restore !== null && !restored) return
    if (attachments.uploadsPending) {
      toastInfo(t('compose.toast.switchWhileUploading'))
      return
    }
    const snapshot = hasUnsaved() ? getSnapshot() : null
    const focus = readSwitchFocus()
    endSession()
    markClean()
    if (snapshot !== null) {
      const plan = planQ.data
      const added = source.restore?.handoff?.added
      const to = withoutPlanned(snapshot.to, plan?.to, added)
      const cc = withoutPlanned(snapshot.cc, plan?.cc, added)
      const bcc = withoutPlanned(snapshot.bcc, plan?.bcc, added)
      const originals = new Set(
        (
          queryClient.getQueryData<EmailDetail | null>(qk.email.detail(internalId))?.attachments ??
          []
        ).map((a) => a.id)
      )
      const attached = snapshot.attachments.filter(hasAttachmentSource)
      stashComposeHandoff(
        { mode: next, internalId },
        {
          draft: {
            ...snapshot,
            mode: next,
            to,
            cc,
            bcc,
            subject: snapshot.subject === (plan?.subject ?? '') ? '' : snapshot.subject,
            // 原邮件的附件只跟着转发走，换到转发时会重新带上。不涉及转发时，有的话是用户自己加的。
            attachments:
              mode === 'forward' || next === 'forward'
                ? attached.filter(
                    (a) => a.attachmentId === undefined || !originals.has(a.attachmentId)
                  )
                : attached,
            fwdHydrated: next !== 'forward',
            dirty: true,
            planPending: true
          },
          bodyFinal: snapshot.bodyHtml !== null && planApplied,
          added: [...to, ...cc, ...bcc],
          ...focus
        }
      )
      if (failedUploads > 0) {
        toastInfo(t('compose.toast.failedAttachmentsDropped', { n: failedUploads }))
      }
    }
    useComposeStore.getState().openCompose(internalId, next)
  }
  useEffect(() => {
    switchModeRef.current = switchMode
  })

  /** 这次按键是不是给这个撰写面板的。Esc 放宽一些：焦点停在别处的按钮或列表行上也算。 */
  const ownsKey = (evt: KeyboardEvent, action: ComposeKeyAction): boolean => {
    if (evt.isComposing) return false
    // 写新邮件的浮窗盖在上面时，按键归它。
    if (variant !== 'modal' && useComposeNewStore.getState().open) return false
    const { target } = evt
    const scope =
      variant === 'modal' ? panelRef.current?.closest('[role="dialog"]') : panelRef.current
    if (target instanceof Node && scope?.contains(target)) return true
    // 只是翻到、还没碰过的草稿或回复，不能一按就发出去。
    if (target === document.body) return action === 'close' || !isPassingBy()
    return action === 'close' && !isEditableTarget(target) && !isInsideOverlay(target)
  }
  /** 收件人框里打了一半的地址要失焦才会收进去；按键触发时没有失焦这一步。 */
  const commitTyping = (): void => {
    const active = document.activeElement
    if (!(active instanceof HTMLInputElement) || !panelRef.current?.contains(active)) return
    flushSync(() => active.blur())
    active.focus({ preventScroll: true })
  }
  /** 显示抄送或密送一栏，并把光标放进去。 */
  const showRecipientField = (field: 'cc' | 'bcc'): void => {
    flushSync(() => (field === 'cc' ? setCcVisible(true) : setBccVisible(true)))
    if (panelRef.current) fieldByLabel(panelRef.current, t(`compose.${field}`))?.focus()
  }
  const keyActions: Record<ComposeKeyAction, () => void> = {
    send: handleSendClick,
    save: handleSaveDraft,
    close: () => {
      // 信已经交出去了，这时按 Esc 取消不了发送，不能表现得像取消了。
      if (!sendPending) attemptClose(onClose)
    },
    attach: () => {
      if (!busy) attachments.fileInputRef.current?.click()
    },
    cc: () => showRecipientField('cc'),
    bcc: () => showRecipientField('bcc')
  }
  const keysRef = useRef({ ownsKey, commitTyping, actions: keyActions })
  useEffect(() => {
    keysRef.current = { ownsKey, commitTyping, actions: keyActions }
  })
  const runKey = useCallback((evt: KeyboardEvent, action: ComposeKeyAction): boolean => {
    if (!keysRef.current.ownsKey(evt, action)) return false
    // 面板里开着菜单时，Esc 只关菜单。
    if (
      action === 'close' &&
      panelRef.current?.querySelector('[role="menu"], [role="listbox"]') != null
    ) {
      return false
    }
    evt.preventDefault()
    if (evt.repeat) return true
    keysRef.current.commitTyping()
    keysRef.current.actions[action]()
    return true
  }, [])
  const keysEnabled = { allowInEditable: true, enabled: !sendOpen && !libraryPickerOpen }
  useKeymapShortcut(
    'composeSend',
    useCallback((evt) => runKey(evt, 'send'), [runKey]),
    keysEnabled
  )
  useKeymapShortcut(
    'composeSaveDraft',
    useCallback((evt) => runKey(evt, 'save'), [runKey]),
    keysEnabled
  )
  useKeymapShortcut(
    'composeClose',
    useCallback((evt) => runKey(evt, 'close'), [runKey]),
    keysEnabled
  )
  useKeymapShortcut(
    'composeAttach',
    useCallback((evt) => runKey(evt, 'attach'), [runKey]),
    keysEnabled
  )
  useKeymapShortcut(
    'composeShowCc',
    useCallback((evt) => runKey(evt, 'cc'), [runKey]),
    keysEnabled
  )
  useKeymapShortcut(
    'composeShowBcc',
    useCallback((evt) => runKey(evt, 'bcc'), [runKey]),
    keysEnabled
  )

  // ⌘K：撰写打开时，它自己的操作排在最前（后登记的在前）。
  useRegisterPaletteCommands(
    'compose',
    [
      {
        id: 'send',
        label: t('palette.commands.composeSend'),
        keywords: ['send', '发送'],
        icon: Send,
        shortcut: 'composeSend',
        run: handleSendClick
      },
      {
        id: 'saveDraft',
        label: t('palette.commands.composeSaveDraft'),
        keywords: ['save draft', '存草稿 保存'],
        icon: Save,
        shortcut: 'composeSaveDraft',
        run: handleSaveDraft
      },
      {
        id: 'aiDraftReply',
        label: t('compose.aiRedraftCommand'),
        keywords: ['ai draft reply redraft', 'AI 起草回复 重新起草'],
        icon: Sparkles,
        enabled: canRedraft && !busy && !redrafting,
        run: () => void redraft()
      },
      ...(
        [
          ['polish', 'aiRewritePolish', 'ai polish rewrite improve', 'AI 改写 润色'],
          ['shorten', 'aiRewriteShorten', 'ai shorten rewrite concise', 'AI 改写 缩短 精简'],
          ['formal', 'aiRewriteFormal', 'ai formal rewrite professional', 'AI 改写 正式'],
          [
            'translate',
            'aiRewriteTranslate',
            'ai translate rewrite english chinese',
            'AI 翻译 中英'
          ]
        ] as const
      ).map(([instruction, labelKey, en, zh]) => ({
        id: labelKey,
        label: t(`palette.commands.${labelKey}`),
        keywords: [en, zh],
        icon: Wand2,
        enabled: canRewrite && !busy && !rewriting && rewriteBlocked === null,
        run: () => void rewrite(instruction)
      })),
      {
        id: 'attach',
        label: t('palette.commands.composeAttach'),
        keywords: ['attach file', '附件 添加附件'],
        icon: Paperclip,
        shortcut: 'composeAttach',
        enabled: !busy,
        run: () => attachments.fileInputRef.current?.click()
      },
      {
        id: 'library',
        label: t('palette.commands.composeLibrary'),
        keywords: ['library attach', '资料库 附件'],
        icon: FileDown,
        enabled: libraryPickerAvailable && !busy,
        run: () => setLibraryPickerOpen(true)
      },
      {
        id: 'signature',
        label: t('palette.commands.composeSignature'),
        keywords: ['signature', '签名'],
        icon: PenLine,
        enabled: !!signature && !busy,
        run: insertSignature
      },
      {
        id: 'showCc',
        label: t('palette.commands.composeShowCc'),
        keywords: ['cc', '抄送'],
        icon: UserPlus,
        shortcut: 'composeShowCc',
        enabled: !ccVisible,
        run: () => showRecipientField('cc')
      },
      {
        id: 'showBcc',
        label: t('palette.commands.composeShowBcc'),
        keywords: ['bcc', '密送'],
        icon: UserPlus,
        shortcut: 'composeShowBcc',
        enabled: !bccVisible,
        run: () => showRecipientField('bcc')
      },
      {
        id: 'discard',
        label: isDraftEdit
          ? t('palette.commands.composeDeleteDraft')
          : t('palette.commands.composeDiscard'),
        keywords: ['discard delete', '丢弃 删除草稿'],
        icon: Trash2,
        enabled: !busy,
        run: handleDiscard
      }
    ],
    {
      title: t('palette.context.compose', { subject: subject || t('compose.untitled') }),
      enabled: formReady && !sendOpen
    }
  )

  const headerHint =
    isDraftEdit || isNew
      ? subject || t('compose.untitled')
      : planQ.isLoading
        ? t('compose.loadingPlan')
        : planQ.isError
          ? t('compose.planError')
          : subject || t('compose.untitled')

  const missingNames = attachments.attachList.filter(needsReattach).map((a) => a.filename)
  const [missingSeen, setMissingSeen] = useState('')
  const missingKey = missingNames.join('/')

  return (
    <main
      ref={panelRef}
      aria-label={t('compose.panelAria')}
      onFocus={takeOver}
      onDragEnter={attachments.handleDragEnter}
      onDragOver={attachments.handleDragOver}
      onDragLeave={attachments.handleDragLeave}
      onDrop={attachments.handleDrop}
      className={cn(
        'relative flex flex-col min-h-0 overflow-hidden',
        variant === 'modal' ? 'h-full' : 'flex-1 min-w-0'
      )}
    >
      {attachments.isDragActive && (
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 z-40 flex items-center justify-center bg-ink-2/90"
        >
          <span className="inline-flex items-center gap-2 text-body font-medium text-ink-fg">
            <PaperclipIcon size={20} />
            {t('compose.dropHint')}
          </span>
        </div>
      )}

      <ComposeActionHeader
        mode={mode}
        modeLocked={busy || (source.restore !== null && !restored)}
        onSwitchMode={switchMode}
        busy={busy}
        sendBlocked={sendBlocked}
        saveBlocked={saveBlocked}
        uploading={uploading}
        sendPending={sendPending}
        savePending={savePending}
        lastSavedAt={lastSavedAt}
        signature={signature}
        libraryPickerAvailable={libraryPickerAvailable}
        headerHint={headerHint}
        fileInputRef={attachments.fileInputRef}
        onSendClick={handleSendClick}
        onDiscard={handleDiscard}
        onSaveDraftClick={handleSaveDraftClose}
        onInsertSignature={insertSignature}
        onOpenLibraryPicker={() => setLibraryPickerOpen(true)}
        onFilesSelected={attachments.handleFilesSelected}
        onAiRedraft={canRedraft ? () => void redraft() : undefined}
        aiRedrafting={redrafting}
        onAiRewrite={canRewrite ? (instruction) => void rewrite(instruction) : undefined}
        aiRewriting={rewriting}
        aiRewriteTarget={rewriteView.selection ? 'selection' : 'whole'}
        aiRewriteBlocked={rewriteBlocked}
      />

      {!isDraftEdit && planQ.isError && (
        <ComposeNoticeBar
          tone="fail"
          message={t('compose.planError')}
          hint={t('compose.planErrorHint')}
          actionLabel={t('common.reload')}
          onAction={() => void planQ.refetch()}
        />
      )}
      {isDraftEdit && draftQ.isError && (
        <ComposeNoticeBar
          tone="fail"
          message={t('compose.draftLoadError')}
          hint={describeError(draftQ.error, t).message}
          actionLabel={t('common.reload')}
          onAction={() => void draftQ.refetch()}
        />
      )}
      {(recovery !== null || sendUnknown) && dirty && (
        <ComposeNoticeBar
          tone={sendUnknown || recovery === 'trimmed' ? 'warn' : undefined}
          message={t(
            sendUnknown
              ? recovery === 'trimmed'
                ? 'compose.recoveredUnknownTrimmed'
                : 'compose.recoveredUnknown'
              : recovery === 'trimmed'
                ? 'compose.recoveredTrimmed'
                : 'compose.recovered'
          )}
          actionLabel={t('compose.recoveredDiscard')}
          onAction={() => discardChanges(onRemount)}
          onDismiss={() => {
            setRecovery(null)
            setSendUnknown(false)
          }}
        />
      )}
      {missingNames.length > 0 && missingKey !== missingSeen && (
        <ComposeNoticeBar
          tone="warn"
          message={t('compose.attachTray.missingNotice', {
            names: missingNames.join(t('compose.attachTray.nameSeparator'))
          })}
          actionLabel={t('compose.attachTray.pickFiles')}
          onAction={() => attachments.fileInputRef.current?.click()}
          onDismiss={() => setMissingSeen(missingKey)}
        />
      )}
      {offerSavedOther && (
        <ComposeNoticeBar
          message={t('compose.savedReply.notice', {
            time: savedAtLabel(savedOther.savedAtMs),
            mode: t(
              savedOther.mode === 'reply-all'
                ? 'compose.modeReplyAll'
                : savedOther.mode === 'forward'
                  ? 'compose.modeForward'
                  : 'compose.modeReply'
            )
          })}
          actionLabel={t('compose.savedReply.continue')}
          onAction={continueSaved}
          onDismiss={() => setSavedOther(null)}
        />
      )}
      {planSuggestion !== null && (
        <ComposeNoticeBar
          tone="ai"
          message={t('compose.planSuggestionReady')}
          actionLabel={t('compose.planSuggestionInsert')}
          onAction={() => {
            editor?.chain().focus('end').insertContent(planSuggestion).run()
            setPlanSuggestion(null)
          }}
          onDismiss={() => setPlanSuggestion(null)}
        />
      )}
      {redraftLate !== null && (
        <ComposeNoticeBar
          tone="ai"
          message={t('compose.aiRedraftLate')}
          actionLabel={t('compose.aiRedraftReplace')}
          onAction={() => {
            applyRedraft(redraftLate)
            setRedraftLate(null)
          }}
          secondaryLabel={t('compose.aiRedraftAppend')}
          onSecondary={() => {
            editor?.chain().focus('end').insertContent(redraftLate).run()
            setRedraftLate(null)
          }}
          onDismiss={() => setRedraftLate(null)}
        />
      )}
      {rewriteBefore !== null && (
        <ComposeNoticeBar
          tone="ai"
          message={t('compose.aiRewrite.notice')}
          actionLabel={t('compose.aiRewrite.restore')}
          onAction={() =>
            editor?.chain().focus().setContent(rewriteBefore, { emitUpdate: true }).run()
          }
          onDismiss={() => setRewriteBefore(null)}
        />
      )}
      {aiBody && (
        <ComposeNoticeBar
          tone="ai"
          message={t('compose.aiSuggestion')}
          actionLabel={t('compose.aiSuggestionClear')}
          onAction={() => editor?.chain().focus().clearContent(true).run()}
          onDismiss={() => setAiBody(false)}
        />
      )}

      <div inert={locked} className="flex min-h-0 flex-1 flex-col">
        <ComposeHeaderFields
          selfEmail={selfEmail}
          isNew={isNew}
          to={to}
          cc={cc}
          bcc={bcc}
          subject={subject}
          importance={importance}
          ccVisible={ccVisible}
          bccVisible={bccVisible}
          onToChange={withDirty(setTo)}
          onCcChange={withDirty(setCc)}
          onBccChange={withDirty(setBcc)}
          onSubjectChange={withDirty(setSubject)}
          onImportanceChange={withDirty(setImportance)}
          onShowCc={() => setCcVisible(true)}
          onShowBcc={() => setBccVisible(true)}
          onCollapse={collapse}
          onTyping={handleTyping}
          recipientError={
            recipientError === null ||
            (recipientError.text === null &&
              (isOverlayMode(mode) ? to : [...to, ...cc, ...bcc]).length > 0)
              ? null
              : {
                  field: recipientError.field,
                  message:
                    recipientError.text !== null
                      ? t('compose.recipient.invalid', { text: recipientError.text })
                      : cc.length + bcc.length > 0
                        ? t('compose.toast.toFieldRequired')
                        : t('compose.toast.toRequired')
                }
          }
          justAdded={justAdded}
        />

        {editor && (
          <ComposeFormatToolbar
            editor={editor}
            lineHeight={lineHeightChoice}
            onLineHeightChange={withDirty(setLineHeightChoice)}
          />
        )}

        <div
          data-testid="compose-scroll-owner"
          className="flex-1 min-h-0 overflow-y-auto scrollbar-thin flex flex-col"
          style={{ scrollbarGutter: 'stable' }}
        >
          {mode === 'forward' && attachments.fwdAttachState === 'error' && (
            <ComposeNoticeBar
              tone="fail"
              message={t('compose.forwardAttachError')}
              actionLabel={t('common.reload')}
              onAction={attachments.retryForwardAttachments}
            />
          )}

          {attachments.attachList.length > 0 && (
            <AttachmentTray
              items={attachments.attachList.map((a) => ({
                localId: a.localId,
                filename: a.filename,
                size: a.size,
                status: a.status,
                previewUrl: a.previewUrl,
                needsReattach: needsReattach(a)
              }))}
              onAdd={() => attachments.fileInputRef.current?.click()}
              onRemove={attachments.removeAttachment}
              onRetry={attachments.retryAttachment}
              className="shrink-0"
            />
          )}

          <ComposeEditor
            editor={editor}
            lineHeight={effectiveLineHeight}
            loading={planLoading || (draftLoading && !draftQ.isError)}
          />

          {quoteHtml && (!isDraftEdit || preserveOriginal || splitQuote) && (
            <div className="flex min-h-0 shrink-0 flex-col px-4 pb-4">
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setQuoteOpen((v) => !v)}
                  aria-expanded={quoteOpen}
                  className="flex shrink-0 items-center gap-1.5 rounded-[var(--r-ctl)] py-2 text-aux text-ink-fg-2 transition-colors duration-fast hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
                >
                  <CollapseChevron expanded={quoteOpen} />
                  {t(
                    isDraftEdit
                      ? preserveOriginal
                        ? 'compose.quote.original'
                        : 'compose.quote.reply'
                      : mode === 'forward'
                        ? 'compose.quote.forward'
                        : 'compose.quote.reply'
                  )}
                </button>
                {isDraftEdit && preserveOriginal && (
                  <span className="truncate text-aux text-ink-fg-2">
                    {t('compose.richPreserveHint')}
                  </span>
                )}
              </div>
              {quoteOpen && (
                <div className="border-l border-[var(--hairline-strong)] pl-4">
                  <EmailBodyFrame
                    internalId={internalId}
                    attachments={quoteAttachments}
                    htmlOverride={isDraftEdit ? quoteHtml : undefined}
                  />
                </div>
              )}
            </div>
          )}

          {!isDraftEdit && mode !== 'forward' && planAttachments > 0 && (
            <div className="shrink-0 px-4 pb-4 text-aux text-ink-fg-2">
              {t('compose.attachmentsNote', { n: planAttachments })}
            </div>
          )}
        </div>
      </div>

      <SendConfirmDialog
        open={sendOpen}
        to={to}
        cc={cc}
        bcc={bcc}
        attachments={
          (mode === 'forward' ? 0 : planAttachments) + attachments.readyAttachments.length
        }
        failedAttachments={failedUploads}
        pending={sendPending}
        onConfirm={startSend}
        onCancel={() => setSendOpen(false)}
      />
      {libraryPickerAvailable && (
        <LibraryFilePickerDialog
          open={libraryPickerOpen}
          onOpenChange={setLibraryPickerOpen}
          onConfirm={attachments.addLibraryFiles}
        />
      )}
    </main>
  )
}

/** 撰写面板自己处理的键。 */
type ComposeKeyAction = 'send' | 'save' | 'close' | 'attach' | 'cc' | 'bcc'

/** Store-driven wrapper (reply / reply-all / forward overlay). 草稿编辑态由 EmailDetail
 *  直接渲染 ComposePanelInner (mode='draft-edit'), 不走此 store。 */
export function ComposePanel({
  initialTabDraft,
  guardRef,
  onSent,
  onSnapshot
}: Pick<
  Props,
  'initialTabDraft' | 'guardRef' | 'onSent' | 'onSnapshot'
> = {}): React.ReactElement | null {
  const open = useComposeStore((s) => s.open)
  const internalId = useComposeStore((s) => s.internalId)
  const mode = useComposeStore((s) => s.mode)
  const closeCompose = useComposeStore((s) => s.closeCompose)

  if (!open || internalId === null) return null
  return (
    <ComposePanelInner
      key={`${internalId}-${mode}`}
      internalId={internalId}
      mode={mode}
      onClose={closeCompose}
      initialTabDraft={initialTabDraft}
      guardRef={guardRef}
      onSent={onSent}
      onSnapshot={onSnapshot}
    />
  )
}
