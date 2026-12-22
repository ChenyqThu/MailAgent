// DESIGN.md §5 + mockup-inbox.html line 850+. flex-1 detail column with
// bg-ink-3 (one tier brighter than EmailList's ink-2). Vertical structure:
//   - 48px EmailToolbar
//   - scroll container (scrollbar-thin) with sticky subject, meta grid,
//     matter/meeting cards, AI fields, thread attachments, body iframe, attachments.

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useTranslation } from 'react-i18next'
import { useQuery, useQueryClient, keepPreviousData } from '@tanstack/react-query'
import {
  Archive,
  CalendarPlus,
  CircleCheck,
  Flag,
  FolderInput,
  FolderKanban,
  Forward,
  Languages,
  Mail,
  MailOpen,
  Pin,
  PinOff,
  Reply,
  ReplyAll,
  Sparkles
} from 'lucide-react'

import { gsap, useGSAP, DUR } from '@shared/lib/gsap'
import { useExitAnimation } from '@shared/hooks/useExitAnimation'
import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { useReducedMotion } from '@shared/hooks/useReducedMotion'
import { FLAG_NEXT_LABEL_KEY, threadFlagState } from '@shared/hooks/useEmailFlagMutation'
import { useMailApi } from '@shared/hooks/useMailApi'
import { useMailBackendKind } from '@shared/hooks/useMailBackendKind'
import { isInsideOverlay } from '@shared/hooks/useShortcut'
import { parseAddressList, parseSender } from '@shared/lib/mail_parse'
import { isDraftsMailbox } from '@shared/lib/mailboxSemantics'
import { calendarUiEnabled, detectUiPlatform } from '@shared/lib/mailBackend'
import { shortcutDisplay } from '@shared/lib/formatShortcut'
import { useDeferredHidden } from '@shared/lib/deferredCommit'
import { qk } from '@shared/lib/queryKeys'
import { mapLanguage } from '@shared/lib/ai_mapping'
import { useIsBelowLg } from '@shared/hooks/useMediaQuery'
import { useActiveEmail } from '@shared/state/active-email'
import {
  savedRepliesFor,
  savedRepliesVersion,
  subscribeSavedReplies
} from '@shared/state/compose-recovery'
import { useBatch } from '@shared/state/batch'
import { isComposerActive, useComposeStore } from '@shared/state/compose'
import { canOpenDetachedWindow, useDetachedMode } from '@shared/state/detached-mode'
import { useTogglePin } from '@shared/hooks/usePinnedSync'
import { usePinned } from '@shared/state/pinned'
import { openChatModal, startChatWithPrompt } from '@shared/state/ai-chat-panel'
import { openNewEvent } from '@shared/state/new-event'
import { EmptyState } from '@shared/components/feedback/EmptyState'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { Skeleton } from '@shared/components/feedback/LoadingSkeleton'
import { ArrowLeftIcon, CircleAlert, MailIcon, RefreshCwIcon } from '@shared/components/icons'
import { ShimmerText } from '@shared/components/ShimmerText'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Surface } from '@shared/components/ui/Surface'
import type { ComposeMode } from '@shared/api/types'

import { EmailBodyFrame } from './EmailBodyFrame'
import { EmailToolbar } from './EmailToolbar'
import { useMoveToFolder } from './useMoveToFolder'
import { ThreadAttachmentBar } from './ThreadAttachmentBar'
import { useRegisterPaletteCommands } from '../command/paletteCommands'
import { AIFieldsBlock } from '../ai/AIFieldsBlock'
import { MeetingInviteCard } from '../calendar/MeetingInviteCard'
import { eventPrefillFromEmail } from '../calendar/lib/emailEventPrefill'
import {
  buildMatterResourceLookupKeys,
  deriveMatterLinkButtonState,
  mergeMatterResourceLinkHits
} from '../matters/matterResource'
import { useMattersApi, useMattersEnabled } from '../matters/hooks'
import { useContactsApi, useContactsEnabled } from '../contacts/hooks'
import { MatterBelongsCard } from '../matters/MatterBelongsCard'
import { MatterLinkPopover } from '../matters/MatterLinkPopover'
import { useTriggerV2Enabled } from '../agents/hooks'
import { threadFollowupPrefill, useAgentsNavigation } from '../agents/navigation'
import { ComposePanel, ComposePanelInner } from './compose/ComposePanel'
import { EMAIL_DRAFT_HIDE_SCOPE } from './compose/draftActions'
import { isOverlayMode } from './compose/composeTabDraft'
import { useEmailDetailTranslation } from './detail/useEmailDetailTranslation'
import { useEmailDetailActions } from './detail/useEmailDetailActions'
import { useEmailTabSync } from './detail/useEmailTabSync'
import type { EmailDetailEmbed } from './detail/embed'
import { EmailDetailMetaGrid, EmailDetailSubjectBar } from './detail/EmailDetailHeader'

interface Props {
  internalId: number | null
  /** 嵌在别的页面的侧边里。 */
  embed?: EmailDetailEmbed
}

function EmptyShell({
  embedded,
  children
}: {
  embedded: boolean
  children: React.ReactNode
}): React.ReactElement {
  // <lg 详情覆盖列表时，loading / error 等空态分支没有 EmailToolbar 的返回按钮，
  // 这里自带返回入口防止窄屏卡死。
  const { t } = useTranslation()
  const belowLg = useIsBelowLg()
  const activeId = useActiveEmail((s) => s.activeInternalId)
  const setActive = useActiveEmail((s) => s.setActive)
  if (embedded) {
    return <div className="flex min-h-0 flex-1 items-center justify-center">{children}</div>
  }
  return (
    <main
      aria-label={t('nav.domain.mail')}
      className="relative flex-1 min-w-0 flex items-center justify-center"
    >
      {belowLg && activeId !== null && (
        <HoverTip text={t('toolbar.backToList', { defaultValue: '返回列表' })} asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            onClick={() => setActive(null)}
            aria-label={t('toolbar.backToList', { defaultValue: '返回列表' })}
            className="absolute left-2 top-1.5 lg:hidden"
          >
            <ArrowLeftIcon active={false} />
          </Button>
        </HoverTip>
      )}
      {children}
    </main>
  )
}

export function EmailDetail({ internalId, embed }: Props): React.ReactElement {
  const { t } = useTranslation()
  const embedded = embed !== undefined
  const mailApi = useMailApi()
  const mattersApi = useMattersApi()
  const mattersEnabled = useMattersEnabled()
  const triggerV2Enabled = useTriggerV2Enabled()
  const isDetachedWindow = useDetachedMode((s) => s.isDetached)
  const [matterMenuOpen, setMatterMenuOpen] = useState(false)
  const [moveOpen, setMoveOpen] = useState(false)
  const matterAnchorRef = useRef<HTMLDivElement | null>(null)
  const togglePin = useTogglePin()
  const isPinned = usePinned((s) => (internalId !== null ? s.isPinned(internalId) : false))

  // 切邮件时收起捕获浮层（锚定的是上一封）。
  const [lastInternalId, setLastInternalId] = useState<number | null>(internalId)
  if (lastInternalId !== internalId) {
    setLastInternalId(internalId)
    setMatterMenuOpen(false)
    setMoveOpen(false)
  }

  // 切邮件时用 keepPreviousData 让上一封 detail/ai 继续显示直到新数据到达，避免闪 Loading 态。
  const detailQ = useQuery({
    queryKey: qk.email.detail(internalId),
    queryFn: () => mailApi.email.get(internalId as number),
    enabled: internalId !== null,
    staleTime: 30_000,
    placeholderData: keepPreviousData
  })

  const aiQ = useQuery({
    queryKey: qk.email.ai(internalId),
    queryFn: () => mailApi.email.aiFields(internalId as number),
    enabled: internalId !== null,
    staleTime: 30_000,
    placeholderData: keepPreviousData
  })
  const ai = aiQ.data ?? null
  const langRaw = ai?.labels_raw?.language
  const lang = mapLanguage(typeof langRaw === 'string' ? langRaw : null)
  const langIsEn = lang === 'en'
  // 切换邮件期间 ai 还是上一封的，这时按还不知道语言处理。
  const langIsZh = lang === 'zh' && ai?.internal_id === internalId

  const matterLookupKeys = useMemo(
    () => buildMatterResourceLookupKeys(internalId, detailQ.data?.thread_id),
    [detailQ.data?.thread_id, internalId]
  )
  const matterLookupQ = useQuery({
    queryKey: qk.matters.resourceLookup('mailagent', matterLookupKeys),
    queryFn: () => mattersApi.lookupResourceLinks('mailagent', matterLookupKeys),
    enabled:
      mattersEnabled &&
      detailQ.data !== null &&
      detailQ.data !== undefined &&
      matterLookupKeys.length > 0,
    staleTime: 10_000
  })
  const linkedMatters = useMemo(
    () => mergeMatterResourceLinkHits(matterLookupQ.data, matterLookupKeys),
    [matterLookupKeys, matterLookupQ.data]
  )
  const matterLinkState = deriveMatterLinkButtonState(linkedMatters.length)

  const matterThreadQ = useQuery({
    queryKey: qk.email.thread(detailQ.data?.thread_id ?? null),
    queryFn: () => mailApi.email.listByThread(detailQ.data?.thread_id ?? null),
    enabled: mattersEnabled && Boolean(detailQ.data?.thread_id),
    staleTime: 30_000,
    meta: { optional: '只用来给新建事项预填这条线程有几封，读不到按 1 封算' }
  })

  const { enabled: contactsEnabled } = useContactsEnabled()
  const contactsApi = useContactsApi()
  const resolveAddresses = useMemo(() => {
    const data = detailQ.data
    if (!data) return [] as string[]
    const out = new Set<string>()
    const senderEmail = parseSender(data.sender).email
    if (senderEmail.includes('@')) out.add(senderEmail.trim().toLowerCase())
    for (const entry of [
      ...parseAddressList(data.to_addr),
      ...parseAddressList(data.cc_addr ?? null)
    ]) {
      if (entry.email.includes('@')) out.add(entry.email.trim().toLowerCase())
    }
    return [...out].sort()
  }, [detailQ.data])
  const contactResolveQ = useQuery({
    queryKey: qk.contacts.resolve(resolveAddresses),
    queryFn: () => contactsApi.resolve(resolveAddresses),
    enabled: contactsEnabled && resolveAddresses.length > 0,
    staleTime: 30_000
  })
  const resolvedContacts = contactResolveQ.data?.items

  const translation = useEmailDetailTranslation({
    internalId,
    langIsEn,
    langIsZh,
    isDraft: isDraftsMailbox(detailQ.data?.mailbox)
  })
  const actions = useEmailDetailActions({ internalId, detailData: detailQ.data, embed })
  const bodyScopeRef = useRef<HTMLDivElement>(null)
  const hiddenDrafts = useDeferredHidden(EMAIL_DRAFT_HIDE_SCOPE)
  // 存过、还没发出的回复草稿：回复按钮上加标记。存下、发出、删掉时重读。
  useSyncExternalStore(subscribeSavedReplies, savedRepliesVersion)
  const savedDraftModes =
    internalId === null
      ? []
      : savedRepliesFor(internalId)
          .filter((saved) => !hiddenDrafts.has(String(saved.rowId)))
          .map((saved) => saved.mode)
          .filter(isOverlayMode)
  const tabSync = useEmailTabSync({
    internalId,
    detailData: detailQ.data,
    detailIsSuccess: detailQ.isSuccess,
    detailIsPlaceholderData: detailQ.isPlaceholderData,
    bodyScopeRef,
    embed
  })

  // B1 — compose overlay 进/退场.
  const { shouldRender: composeShouldRender, scopeRef: composeScopeRef } =
    useExitAnimation<HTMLDivElement>(tabSync.composeOpenHere, {
      backdrop: false,
      from: { autoAlpha: 0, y: 20 }
    })

  // B2 — 切邮件时正文内容区交叉淡入 (fromTo 终点恒 1, 防快速连切中途值累积).
  const reduceMotion = useReducedMotion()
  useGSAP(
    () => {
      if (reduceMotion) return
      const el = bodyScopeRef.current
      if (!el) return
      gsap.fromTo(el, { autoAlpha: 0 }, { autoAlpha: 1, duration: DUR.fast, overwrite: 'auto' })
    },
    { dependencies: [internalId, reduceMotion], scope: bodyScopeRef }
  )

  const handleAiResearchMatter = useCallback((): void => {
    if (internalId === null) return
    setMatterMenuOpen(false)
    startChatWithPrompt(t('toolbar.createMatterPrompt'), internalId)
  }, [internalId, t])

  // 切换邮件期间 detailQ.data 还是上一封的，命令要等当前这封到了再登记。
  const commandEmail =
    detailQ.data && detailQ.data.internal_id === internalId && !detailQ.isError
      ? detailQ.data
      : null
  const isRead = commandEmail?.is_read === true
  // 按钮显示的和点下去执行的读同一处：列表缓存，加上 AI 字段里的处理状态（详情不带它）。
  // 哪里都读不到是否已完成时为 null，旗标按钮不可用。
  const queryClient = useQueryClient()
  const subscribeQueryCache = useCallback(
    (onChange: () => void) => queryClient.getQueryCache().subscribe(onChange),
    [queryClient]
  )
  // 在折叠的线程里时按整条线程算，与列表上那一行的旗标一致。
  const knownFlagState = useSyncExternalStore(subscribeQueryCache, () =>
    internalId === null ? null : threadFlagState(queryClient, internalId)
  )
  const flagState = knownFlagState ?? 'none'
  const canArchive = useMailBackendKind() !== 'applescript'
  const moveToFolder = useMoveToFolder()
  // 写信面板盖住详情时，归档会切走这封邮件；关联事项的浮层则被面板挡住。
  const notComposing = !tabSync.composeOpenHere
  /** 正在写的是哪一种回复。 */
  const composingAs = useComposeStore((s) =>
    s.open && s.internalId === internalId ? s.mode : null
  )
  const canReply =
    commandEmail !== null &&
    !isDraftsMailbox(commandEmail.mailbox) &&
    notComposing &&
    !matterMenuOpen
  const { handleOpenCompose } = tabSync
  const composeByKey = useCallback(
    (evt: KeyboardEvent, mode: ComposeMode): boolean => {
      if (evt.repeat || isComposerActive() || isInsideOverlay(evt.target)) return false
      // 不拦的话，这个字母会打进刚打开的编辑器里。
      evt.preventDefault()
      handleOpenCompose(mode)
      return true
    },
    [handleOpenCompose]
  )
  // 回复关掉后把焦点还给打开它的控件；焦点已经有去处时不动。
  const { composeOpenerRef } = tabSync
  const composeShownRef = useRef(false)
  useEffect(() => {
    const closed = composeShownRef.current && !composeShouldRender
    composeShownRef.current = composeShouldRender
    const opener = composeOpenerRef.current
    if (!closed || opener === null) return
    composeOpenerRef.current = null
    const active = document.activeElement
    if (opener.isConnected && (active === null || active === document.body)) {
      opener.focus({ preventScroll: true })
    }
  }, [composeShouldRender, composeOpenerRef])
  useKeymapShortcut(
    'reply',
    useCallback((evt) => composeByKey(evt, 'reply'), [composeByKey]),
    { enabled: canReply }
  )
  useKeymapShortcut(
    'replyAll',
    useCallback((evt) => composeByKey(evt, 'reply-all'), [composeByKey]),
    { enabled: canReply }
  )
  useKeymapShortcut(
    'forward',
    useCallback((evt) => composeByKey(evt, 'forward'), [composeByKey]),
    { enabled: canReply }
  )
  // ⇧E 归档正在看的这封。批量模式里有勾选时让给批量栏。
  const { handleArchive } = actions
  const archiveByKey = useCallback(
    (evt: KeyboardEvent): boolean => {
      if (evt.repeat || isComposerActive() || isInsideOverlay(evt.target)) return false
      if (useBatch.getState().mode === 'on' && useBatch.getState().selectedIds.length > 0) {
        return false
      }
      evt.preventDefault()
      void handleArchive()
      return true
    },
    [handleArchive]
  )
  useKeymapShortcut('archiveEmail', archiveByKey, {
    enabled:
      canArchive &&
      notComposing &&
      commandEmail !== null &&
      !isDraftsMailbox(commandEmail.mailbox) &&
      !matterMenuOpen
  })
  // 工具栏按钮上标着的键：在邮件页由列表响应，嵌在别处时这里没有列表。
  const emailKey =
    (run: () => void) =>
    (evt: KeyboardEvent): boolean => {
      if (evt.repeat || isComposerActive() || isInsideOverlay(evt.target)) return false
      evt.preventDefault()
      run()
      return true
    }
  const embeddedKeys = { enabled: embedded && canReply }
  useKeymapShortcut('toggleRead', emailKey(actions.handleToggleRead), embeddedKeys)
  useKeymapShortcut('toggleFlag', emailKey(actions.handleToggleFlag), {
    enabled: embeddedKeys.enabled && knownFlagState !== null
  })
  useKeymapShortcut(
    'togglePin',
    emailKey(() => {
      if (internalId !== null) void togglePin(internalId)
    }),
    embeddedKeys
  )
  // 中文邮件不需要翻译；已经有译文的仍能切换。
  const canTranslate = !langIsZh || translation.hasSegments
  const confirmMailPage = useActiveEmail((s) => s.confirmActive)
  const confirmActive = embedded ? undefined : confirmMailPage
  // 为这封邮件新建日程：表单预填主题、发件人和收件人（去掉自己）、邮件链接，用户确认后才创建。
  const canCreateEvent = calendarUiEnabled(detectUiPlatform())
  const createEventFromEmail = useCallback(async (): Promise<void> => {
    if (!commandEmail) return
    const settings = await queryClient
      .fetchQuery({
        queryKey: qk.settings.all(),
        queryFn: () => mailApi.settings.get(),
        staleTime: 5 * 60_000
      })
      .catch(() => null)
    openNewEvent(eventPrefillFromEmail(commandEmail, settings?.userEmail ?? null, t))
  }, [commandEmail, queryClient, mailApi, t])
  useRegisterPaletteCommands(
    'email',
    [
      {
        id: 'reply',
        label: t('palette.commands.reply'),
        keywords: ['reply', '回复'],
        icon: Reply,
        shortcut: 'reply',
        enabled: composingAs !== 'reply',
        run: () => tabSync.handleOpenCompose('reply')
      },
      {
        id: 'replyAll',
        label: t('palette.commands.replyAll'),
        keywords: ['reply all', '回复全部'],
        icon: ReplyAll,
        shortcut: 'replyAll',
        enabled: composingAs !== 'reply-all',
        run: () => tabSync.handleOpenCompose('reply-all')
      },
      {
        id: 'forward',
        label: t('palette.commands.forward'),
        keywords: ['forward', '转发'],
        icon: Forward,
        shortcut: 'forward',
        enabled: composingAs !== 'forward',
        run: () => tabSync.handleOpenCompose('forward')
      },
      {
        id: 'aiDraftReply',
        label: t('palette.commands.aiDraftReply'),
        keywords: ['ai draft reply', 'AI 起草回复 草稿'],
        icon: Sparkles,
        // 正在写回复时，写信面板登记的同名命令直接把 AI 起草的内容填进这封回复。
        enabled: composingAs !== 'reply' && composingAs !== 'reply-all',
        run: () => startChatWithPrompt(t('chat.quickActions.draftPrompt'), internalId)
      },
      {
        id: 'toggleRead',
        label: isRead ? t('palette.commands.markUnread') : t('palette.commands.markRead'),
        keywords: isRead ? ['mark as unread', '标为未读'] : ['mark as read', '标为已读'],
        icon: isRead ? Mail : MailOpen,
        shortcut: 'toggleRead',
        run: actions.handleToggleRead
      },
      {
        id: 'toggleFlag',
        label: t(FLAG_NEXT_LABEL_KEY[flagState]),
        keywords: ['flag star mark done', '标旗 标记完成 取消完成'],
        icon: Flag,
        shortcut: 'toggleFlag',
        enabled: knownFlagState !== null,
        run: actions.handleToggleFlag
      },
      {
        id: 'markDone',
        label: t('toolbar.markDone'),
        keywords: ['mark as done complete', '标记完成 办完'],
        icon: CircleCheck,
        shortcut: 'markDone',
        enabled: notComposing,
        run: actions.handleMarkDone
      },
      {
        id: 'togglePin',
        label: isPinned ? t('palette.commands.unpin') : t('palette.commands.pin'),
        keywords: isPinned ? ['unpin', '取消置顶'] : ['pin', '置顶'],
        icon: isPinned ? PinOff : Pin,
        shortcut: 'togglePin',
        run: () => {
          if (internalId !== null) void togglePin(internalId)
        }
      },
      {
        id: 'translate',
        label:
          translation.translateStatus === 'translated' ||
          translation.translateStatus === 'translatedUnsaved'
            ? t('translate.showOriginal')
            : translation.hasSegments
              ? t('translate.showTranslation')
              : t('translate.label'),
        keywords: ['translate', '翻译 译文 原文'],
        icon: Languages,
        shortcut: 'translate',
        enabled: notComposing && canTranslate && !translation.isTranslating,
        run: translation.translateOrToggle
      },
      {
        id: 'archive',
        label: t('palette.commands.archive'),
        keywords: ['archive', '归档'],
        icon: Archive,
        shortcut: 'archiveEmail',
        enabled: notComposing && canArchive,
        run: () => actions.handleArchive()
      },
      {
        id: 'moveTo',
        label: t('batchbar.moveTo'),
        keywords: ['move to folder', '移到 移动 文件夹'],
        icon: FolderInput,
        enabled: notComposing && canArchive,
        run: () => setMoveOpen(true)
      },
      {
        id: 'linkMatter',
        label: t('palette.commands.linkMatter'),
        keywords: ['link matter', '关联到事项'],
        icon: FolderKanban,
        enabled: mattersEnabled && notComposing,
        run: () => setMatterMenuOpen(true)
      },
      {
        id: 'askAi',
        label: t('palette.commands.askAi'),
        keywords: ['ask ai chat assistant', '问 AI 对话'],
        icon: Sparkles,
        run: openChatModal
      },
      {
        id: 'newEvent',
        label: t('calendar.fromEmail.action'),
        keywords: ['new event schedule meeting', '新建日程 约会议 安排会议'],
        icon: CalendarPlus,
        enabled: canCreateEvent,
        run: createEventFromEmail
      }
    ],
    {
      title: t('palette.context.email', {
        subject: commandEmail?.subject || t('palette.email.untitled')
      }),
      enabled: commandEmail !== null && !isDraftsMailbox(commandEmail.mailbox)
    }
  )

  if (internalId === null) {
    return (
      <EmptyShell embedded={embedded}>
        <EmptyState
          icon={<MailIcon size={28} strokeWidth={1.5} active={false} />}
          title={t('emailDetail.noSelection.title')}
          hint={t('emailDetail.noSelection.hint', {
            next: shortcutDisplay('nextEmail'),
            prev: shortcutDisplay('prevEmail')
          })}
        />
      </EmptyShell>
    )
  }

  if (detailQ.isLoading) {
    return (
      <EmptyShell embedded={embedded}>
        <ShimmerText text={t('emailDetail.loading')} neutral className="text-aux" />
      </EmptyShell>
    )
  }

  // task 08-20 draft-save C-1: replace 保存删旧草稿导致 404 时凭 stale data 落进 draft-edit 分支。
  if (!detailQ.data || (detailQ.isError && !isDraftsMailbox(detailQ.data.mailbox))) {
    return (
      <EmptyShell embedded={embedded}>
        <div className="flex flex-col items-center">
          <QueryErrorState
            title={t('emailDetail.error.title')}
            hint={detailQ.isError ? undefined : t('errors.notFound')}
            error={detailQ.error}
            onRetry={() => void detailQ.refetch()}
            className="pb-2"
          />
          {!isDetachedWindow && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={embed?.onClose ?? (() => actions.setActive(null))}
            >
              {t('toolbar.backToList')}
            </Button>
          )}
        </div>
      </EmptyShell>
    )
  }

  const email = detailQ.data

  if (isDraftsMailbox(email.mailbox)) {
    // 正在等待删除、或正排队发送：这时改它没有意义，改了也留不住。
    if (hiddenDrafts.has(String(email.internal_id))) {
      return (
        <EmptyShell embedded={embedded}>
          <EmptyState
            icon={<MailIcon size={28} strokeWidth={1.5} active={false} />}
            title={t('emailDetail.draftLeaving.title')}
            hint={t('emailDetail.draftLeaving.hint')}
          />
        </EmptyShell>
      )
    }
    return (
      <ComposePanelInner
        key={`draft-${email.internal_id}`}
        internalId={email.internal_id}
        mode="draft-edit"
        onClose={tabSync.handleDraftEditClose}
        guardRef={tabSync.draftEditGuardRef}
        initialTabDraft={tabSync.composeTabDraft}
      />
    )
  }

  const allAttachments = email.attachments ?? []
  /** 跟进 Agent 只盯这一条线程：有线程 id 用线程 id，没有就用这封的 Message-ID。 */
  const followupThreadKey = email.thread_id || email.message_id?.replace(/^<|>$/g, '') || ''

  // 嵌着时所在的页面已经有自己的 <main>。
  const Root = embedded ? 'div' : 'main'
  return (
    <Root
      aria-label={embedded ? undefined : t('nav.domain.mail')}
      className="relative flex-1 min-w-0 flex flex-col min-h-0"
    >
      {composeShouldRender && (
        <div ref={composeScopeRef} className="absolute inset-0 z-20 flex flex-col bg-ink-1">
          <ComposePanel
            initialTabDraft={tabSync.composeTabDraft}
            guardRef={tabSync.overlayGuardRef}
            onSent={embed?.onSent}
            onSnapshot={embed?.drafts.write}
          />
        </div>
      )}
      {/* 写信面板盖着时，后面的工具栏和正文不能被 Tab 进去。 */}
      <div className="contents" inert={composeShouldRender || undefined}>
        <EmailToolbar
          onBack={embedded ? undefined : () => actions.setActive(null)}
          translate={
            canTranslate
              ? {
                  langIsEn,
                  status: translation.translateStatus,
                  onToggle: translation.translateOrToggle
                }
              : undefined
          }
          onOpenCompose={tabSync.handleOpenCompose}
          savedDraftModes={savedDraftModes}
          onResync={actions.handleResync}
          resyncState={{ pending: actions.pending.resync }}
          onLlmRun={actions.handleLlmRun}
          matter={
            mattersEnabled
              ? {
                  count: linkedMatters.length,
                  state: matterLinkState,
                  open: matterMenuOpen,
                  onToggle: () => setMatterMenuOpen((value) => !value),
                  anchorRef: matterAnchorRef,
                  popover: (
                    <MatterLinkPopover
                      open={matterMenuOpen}
                      anchorRef={matterAnchorRef}
                      source={{
                        internalId: email.internal_id,
                        threadId: email.thread_id ?? null,
                        subject: email.subject,
                        sender: email.sender_name || email.sender,
                        receivedAt: email.date_received ?? null,
                        threadCount: Math.max(1, matterThreadQ.data?.length ?? 1)
                      }}
                      onAiResearch={handleAiResearchMatter}
                      onCreateFollowupAgent={
                        // 独立窗口里没有团队页可去。
                        triggerV2Enabled && followupThreadKey && !isDetachedWindow
                          ? () => {
                              setMatterMenuOpen(false)
                              useAgentsNavigation.getState().openCreate(
                                threadFollowupPrefill(
                                  followupThreadKey,
                                  t('agents.custom.followup.title', {
                                    subject:
                                      (email.subject || '').trim().slice(0, 48) ||
                                      t('emailRow.noSubject')
                                  })
                                )
                              )
                            }
                          : undefined
                      }
                      onClose={() => setMatterMenuOpen(false)}
                    />
                  )
                }
              : undefined
          }
          llmRunState={{ pending: actions.pending.llmRun }}
          onToggleRead={actions.handleToggleRead}
          isRead={email.is_read}
          onToggleFlag={knownFlagState === null ? undefined : actions.handleToggleFlag}
          flagState={flagState}
          onTogglePin={() => {
            if (internalId !== null) void togglePin(internalId)
          }}
          isPinned={isPinned}
          isImportant={email.is_important === true}
          notionUrl={email.notion_url}
          onOpenDetached={
            canOpenDetachedWindow() && !isDetachedWindow
              ? () => mailApi.email.openDetached(email.internal_id)
              : undefined
          }
          onCreateEvent={canCreateEvent ? () => void createEventFromEmail() : undefined}
          moveTo={
            canArchive && notComposing
              ? {
                  open: moveOpen,
                  setOpen: setMoveOpen,
                  internalId: email.internal_id,
                  onMove: (imapName, label) => {
                    if (embed !== undefined) embed.onMoveTo(email.internal_id, imapName, label)
                    else void moveToFolder(email.internal_id, imapName, label)
                  }
                }
              : undefined
          }
          onArchive={canArchive ? () => void actions.handleArchive() : undefined}
          onMarkDone={actions.handleMarkDone}
          onPrev={actions.onPrev}
          onNext={actions.onNext}
          hideStepper={embedded}
        />

        <div
          ref={bodyScopeRef}
          className="email-detail-scroll flex-1 overflow-y-auto scrollbar-thin"
          onScroll={(e) => {
            tabSync.handleBodyScroll(e.currentTarget.scrollTop)
          }}
          // 不看 scroll：恢复上次的滚动位置也会触发它。
          onWheelCapture={confirmActive}
          onPointerDownCapture={confirmActive}
          onKeyDownCapture={confirmActive}
        >
          <EmailDetailSubjectBar
            subject={email.subject}
            langIsEn={langIsEn}
            isTranslating={translation.isTranslating}
            hasTranslation={translation.hasSegments}
            showTranslation={translation.showTranslation}
            translateError={translation.translateError}
            onStartTranslate={translation.startTranslate}
            onToggleTranslation={translation.toggleTranslation}
            onRetranslate={translation.retranslate}
            onDismissTranslateError={translation.dismissTranslateError}
          />

          {/* 文字左右都对齐到 24px；带底色的块往外伸 12px，块里的文字仍落在这条线上。 */}
          <div className="flex flex-col gap-3 px-6 pb-6 pt-3">
            <div>
              <EmailDetailMetaGrid
                key={internalId}
                email={email}
                contactsEnabled={contactsEnabled}
                resolvedContacts={resolvedContacts}
              />
            </div>

            {mattersEnabled && linkedMatters.length > 0 ? (
              <MatterBelongsCard entries={linkedMatters} />
            ) : null}

            {calendarUiEnabled(detectUiPlatform()) && (
              <MeetingInviteCard
                internalId={email.internal_id}
                hasInvite={email.has_meeting_invite === true}
              />
            )}

            {/* 切换邮件期间 ai 和 email 可能分属两封；key 让建议回复的编辑状态不带到下一封。 */}
            {ai?.internal_id === email.internal_id && (
              <div className="animate-in fade-in duration-150 motion-reduce:animate-none">
                <AIFieldsBlock
                  key={email.internal_id}
                  fields={ai}
                  internalId={email.internal_id}
                  onRerun={() => void actions.handleLlmRun()}
                  rerunPending={actions.pending.llmRun}
                  onReply={tabSync.handleOpenCompose}
                />
              </div>
            )}
            {/* 上一封的 AI 数据还挂着、这封的在路上：先占住位置，数据到了正文不被往下推。 */}
            {ai?.internal_id !== email.internal_id &&
              !aiQ.isError &&
              (aiQ.isLoading || (aiQ.isPlaceholderData && aiQ.isFetching)) && (
                <Surface
                  data-testid="ai-fields-skeleton"
                  aria-hidden
                  className="-mx-3 space-y-3 px-3 py-3 [&_.rounded]:bg-ink-4"
                >
                  <Skeleton rows={1} width="1/2" />
                  <Skeleton rows={3} />
                </Surface>
              )}
            {ai?.internal_id !== email.internal_id && aiQ.isError && (
              <Surface className="-mx-3 flex items-center justify-between gap-4 px-3 py-2">
                <p className="flex items-center gap-1.5 text-aux text-ink-fg-1">
                  <CircleAlert size={14} strokeWidth={2} className="shrink-0 text-fail" />
                  {t('ai.fields.loadError')}
                </p>
                <Button
                  type="button"
                  size="sm"
                  variant="secondary"
                  disabled={aiQ.isFetching}
                  onClick={() => void aiQ.refetch()}
                >
                  <RefreshCwIcon />
                  {t('common.reload')}
                </Button>
              </Surface>
            )}

            <ThreadAttachmentBar
              threadId={email.thread_id ?? null}
              activeInternalId={email.internal_id}
              activeSenderName={email.sender_name ?? null}
              activeSender={email.sender}
              activeDate={email.date_received ?? null}
              activeAttachments={allAttachments}
              onJump={embed?.onJump}
            />

            <div className="pt-1">
              <EmailBodyFrame
                internalId={email.internal_id}
                attachments={email.attachments ?? []}
                translations={translation.activeSegments}
                onUserActivity={confirmActive}
              />
            </div>
          </div>
        </div>
      </div>
    </Root>
  )
}
