// 联系人档案：操作条、姓名和往来统计固定在上面，下面分两栏。左栏是画像、组织关系和往来，
// 右栏是邮箱、身份信息和手记；放不下两栏时右栏接在左栏后面。

import { memo, useEffect, useRef, useState } from 'react'
import { useMutation } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'

import { getTeamsApi } from '@shared/api/teams'
import type {
  ContactDetailDto,
  ContactLockableField,
  ContactMailDirection,
  ContactPatchBody
} from '@shared/api/types/contact'
import { CONTACT_FUNCTION_VALUES, CONTACT_SENIORITY_VALUES } from '@shared/api/types/contact'
import { EmptyState } from '@shared/components/feedback/EmptyState'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { useTeamsEnabled } from '@shared/components/teams/hooks'
import {
  ArrowLeftIcon,
  EllipsisIcon,
  MessageSquareIcon,
  SquarePenIcon,
  ContactRoundIcon
} from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Input } from '@shared/components/ui/input'
import { Popmenu } from '@shared/components/ui/Popmenu'
import { Surface } from '@shared/components/ui/Surface'
import { useRegisterPaletteCommands } from '@shared/components/command/registerPaletteCommands'
import { useNowTick } from '@shared/hooks/useNowTick'
import {
  patchCache,
  useOptimisticMutation,
  type CachePatch
} from '@shared/hooks/useOptimisticMutation'
import { cn } from '@shared/lib/cn'
import { asWriteError } from '@shared/lib/ipcErrors'
import { offerUndo } from '@shared/lib/deferredCommit'
import { formatMatterAgo } from '@shared/lib/matterDerive'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { openNewCompose } from '@shared/state/compose-new'
import { useTeamsWorkspace } from '@shared/state/teams'
import { toastSuccess } from '@shared/state/toast'

import { contactMenuItems } from './contactMenu'
import { ContactOrgSection } from './ContactOrgSection'
import { ContactProfileCard } from './ContactProfileCard'
import type { ContactGovernanceTarget, ContactRowActions } from './ContactRow'
import { ContactDetailSkeleton } from './ContactSkeleton'
import { useContactDraft } from './contactDrafts'
import { FIELD_LABEL_KEY, fmtContactMonth } from './contactFields'
import {
  DOSSIER_AVATAR_SIZE,
  DOSSIER_BAR_CLASS,
  DOSSIER_HEAD_CLASS,
  DOSSIER_STATS_CLASS
} from './dossierHead'
import {
  useContactDetail,
  useContactMails,
  useContactMatters,
  useContactPatch,
  useContactTeamsActivity,
  useContactsApi,
  useInvalidateContact
} from './hooks'
import { Monogram } from './Monogram'
import { useContactNavigation } from './navigation'
import {
  AiMark,
  ContactPip,
  GenderPip,
  HiddenPip,
  KindPip,
  LockPill,
  SecHead,
  SelfPip,
  UnsavedMark
} from './parts'
import { ContactActionKeys } from './detail/ContactActionKeys'
import { ContactMailList, ContactMatterList, ContactTeamsList } from './detail/ContactActivityLists'
import { EmailAnchorRow, EnumRow, FieldRow, GenderRow } from './detail/ContactFieldRows'

// ── 档案页 ────────────────────────────────────────────────────────────────────

export interface ContactDetailProps {
  contactId: number
  /** <860px 单列态返回列表。 */
  onBack?: () => void
  /** 治理动作与列表行共用一份（改判/隐藏/self —— 同一套 toast 与失效）。 */
  actions: Pick<ContactRowActions, 'onSetKind' | 'onToggleSelf' | 'onToggleHidden'>
  showBack: boolean
  /** WP3 入口 ①：头部「更多操作 → 合并到另一条记录…」（dialog 挂在 Workspace）。 */
  onMergeRequest?: () => void
}

/** 换人时等多久再换成骨架。本机读一份档案通常几十毫秒，这段时间里留着上一个人的画面。 */
const SWITCH_SKELETON_DELAY_MS = 200

function BackButton({ onBack }: { onBack?: () => void }): React.ReactElement {
  const { t } = useTranslation()
  return (
    <HoverTip asChild text={t('contacts.detail.backToList')} side="bottom">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        onClick={onBack}
        aria-label={t('contacts.detail.backToList')}
      >
        <ArrowLeftIcon />
      </Button>
    </HoverTip>
  )
}

/** 从上级、下级、同事跳过来时，回到来处的入口。不是这样过来的不显示。 */
function BackToPerson({ contactId }: { contactId: number }): React.ReactElement | null {
  const { t } = useTranslation()
  const last = useContactNavigation((state) => state.trail.at(-1))
  const back = useContactNavigation((state) => state.back)
  const fromId = last?.to === contactId ? last.from : null
  // 刚看过的人，档案还在缓存里。
  const from = useContactDetail(fromId, fromId !== null).data
  if (fromId === null) return null
  const name =
    from?.display_name ??
    from?.emails.find((email) => email.is_primary)?.address ??
    from?.emails[0]?.address ??
    '…'
  return (
    <Button type="button" variant="ghost" onClick={back} className="min-w-0 max-w-[200px]">
      <ArrowLeftIcon />
      <span className="truncate">{t('contacts.detail.backToPerson', { name })}</span>
    </Button>
  )
}

/** 打开的这个人在 ⌘K 里的动作，和档案头的按钮、单键（C / H / M）是同一组。做成组件的理由同
 *  `ContactActionKeys`：档案读出来、且没被合并掉时才登记。 */
function ContactPaletteCommands({
  name,
  hidden,
  nameLocked,
  onCompose,
  onToggleHidden,
  onMerge,
  onToggleNameLock
}: {
  name: string
  hidden: boolean
  nameLocked: boolean
  onCompose(): void
  onToggleHidden(): void
  onMerge?: () => void
  onToggleNameLock(): void
}): null {
  const { t } = useTranslation()
  useRegisterPaletteCommands(
    'contact',
    [
      {
        id: 'compose',
        label: t('contacts.action.compose'),
        shortcut: 'contactsCompose',
        run: onCompose
      },
      {
        id: 'hide',
        label: t(hidden ? 'contacts.action.unhide' : 'contacts.action.hide'),
        shortcut: 'contactsHide',
        run: onToggleHidden
      },
      {
        id: 'merge',
        label: t('contacts.action.merge'),
        shortcut: 'contactsMerge',
        enabled: onMerge !== undefined,
        run: () => onMerge?.()
      },
      {
        id: 'toggleLock',
        label: t(nameLocked ? 'palette.contacts.unlockName' : 'palette.contacts.lockName'),
        run: onToggleNameLock
      }
    ],
    { title: t('palette.context.contact', { name }) }
  )
  return null
}

/** 没有档案可看时的右栏：单列态照样留着返回按钮。 */
function DetailNotice({
  showBack,
  onBack,
  children
}: {
  showBack: boolean
  onBack?: () => void
  children: React.ReactNode
}): React.ReactElement {
  return (
    <div className="flex h-full min-h-0 flex-col">
      {showBack ? (
        <div className={DOSSIER_BAR_CLASS}>
          <BackButton onBack={onBack} />
        </div>
      ) : null}
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  )
}

function ContactDetailView({
  contactId,
  onBack,
  actions,
  showBack,
  onMergeRequest,
  leaving,
  mailDirection,
  setMailDirection
}: ContactDetailProps & {
  /** 已经选了别人，这份只是在等那一份读出来：不能操作。 */
  leaving: boolean
  mailDirection: ContactMailDirection
  setMailDirection(direction: ContactMailDirection): void
}): React.ReactElement {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const locale = i18n.language || 'zh-CN'
  const api = useContactsApi()
  const teamsEnabled = useTeamsEnabled()
  const invalidate = useInvalidateContact()
  const detailQuery = useContactDetail(contactId, true)
  const detail = detailQuery.data
  // 常驻详情可能开一整天，「X 分钟前」要跟着走。
  const now = useNowTick()
  const teamsActivityQ = useContactTeamsActivity(contactId, teamsEnabled)

  const openTeamsChatMutation = useMutation({
    mutationFn: async (opts: {
      existingConvId: string | null
      primaryMri: string | null
      email: string | null
      displayName: string | null
    }) => {
      if (opts.existingConvId) {
        return { conversationId: opts.existingConvId, title: opts.displayName ?? opts.email }
      }
      const teamsApi = getTeamsApi()
      const res = await teamsApi.ensureOneOnOne({
        contactId,
        mri: opts.primaryMri ?? undefined,
        email: opts.email ?? undefined,
        displayName: opts.displayName ?? undefined
      })
      return {
        conversationId: res.conversationId,
        title: res.conversation?.displayName ?? opts.displayName ?? opts.email
      }
    },
    onSuccess: (res) => {
      useTeamsWorkspace.getState().selectConversation(res.conversationId, {
        title: res.title ?? undefined
      })
      void navigate({ to: '/teams' })
    },
    onError: (error) => {
      toastFailure({ title: t('contacts.teams.openChatFailed'), error, t })
    }
  })

  const [nameEditing, setNameEditing] = useState(false)
  const [headMenuOpen, setHeadMenuOpen] = useState(false)
  const headMenuRef = useRef<HTMLButtonElement>(null)

  const [prevContactId, setPrevContactId] = useState(contactId)
  if (prevContactId !== contactId) {
    setPrevContactId(contactId)
    setNameEditing(false)
    setHeadMenuOpen(false)
  }

  const openContact = useContactNavigation((state) => state.open)
  const announceLocked = (body: ContactPatchBody): void => {
    // 🔴 `gender` 与 `notes` 都**不落锁**（后端 CONTACT_LOCKABLE_FIELDS 里没有它们）——
    // 漏掉这一层过滤会拿 `FIELD_LABEL_KEY['gender']`（undefined）去 t()，报出一句
    // 「undefined 已保存并锁定」，而且那句话本身就是假的。
    const lockedFields = Object.keys(body).filter(
      (field) => field !== 'notes' && field !== 'gender'
    ) as ContactLockableField[]
    if (lockedFields.length > 0) {
      toastSuccess(t('contacts.toast.locked', { field: t(FIELD_LABEL_KEY[lockedFields[0]!]) }))
    }
  }
  // 手写的内容失败时草稿留着；点选的（职能 / 职级 / 性别）失败就退回原值，提示也就不同。
  const saveText = useContactPatch(t('contacts.toast.saveFailedKept'), announceLocked)
  const saveChoice = useContactPatch(t('contacts.toast.saveFailed'), announceLocked)
  const choose = (body: ContactPatchBody): void => {
    saveChoice(contactId, body).catch(() => {})
  }
  const nameField = useContactDraft(
    contactId,
    'display_name',
    detail?.display_name ?? null,
    (next) => saveText(contactId, { display_name: next })
  )
  const notesField = useContactDraft(contactId, 'notes', detail?.notes ?? null, (next) =>
    saveText(contactId, { notes: next })
  )
  if (nameEditing && nameField.draft === null) setNameEditing(false)
  const nameInputShown =
    nameEditing && nameField.draft !== null && nameField.draft.status !== 'saving'
  const nameRef = useRef<HTMLButtonElement>(null)
  // 用键盘结束改名时，焦点还给姓名。
  const returnNameFocus = useRef(false)
  useEffect(() => {
    if (nameInputShown || !returnNameFocus.current) return
    returnNameFocus.current = false
    nameRef.current?.focus()
  }, [nameInputShown])

  // 锁定、设主邮箱、标曾用都先改详情缓存，失败自动退回；详情由乐观写入收尾时重拉，这里只
  // 失效列表。要改的人写在参数里，不从闭包取（同 useContactPatch：在途时换了人，闭包里的
  // contactId 就成了后一个人）。
  const patchDetail = (
    id: number,
    update: (current: ContactDetailDto) => ContactDetailDto
  ): CachePatch => patchCache<ContactDetailDto>(qk.contacts.detail(id), update, { exact: true })
  const setLock = useOptimisticMutation({
    mutationFn: (input: { contactId: number; field: ContactLockableField; locked: boolean }) =>
      api.setLock(input.contactId, input.field, input.locked),
    optimistic: ({ contactId: id, field, locked }) => [
      patchDetail(id, (current) => {
        const locks = { ...current.identity_locks }
        if (locked) locks[field] = Date.now()
        else delete locks[field]
        return { ...current, identity_locks: locks }
      })
    ],
    errorTitle: t('contacts.toast.saveFailed'),
    onSuccess: (_result, input) => {
      void invalidate()
      if (input.locked) {
        toastSuccess(t('contacts.toast.locked', { field: t(FIELD_LABEL_KEY[input.field]) }))
      } else {
        toastSuccess(t('contacts.toast.unlocked'))
      }
    }
  })
  const lock = (field: ContactLockableField, locked: boolean): void =>
    setLock.mutate({ contactId, field, locked })
  const setPrimary = useOptimisticMutation({
    mutationFn: (input: {
      contactId: number
      email: string
      /** 改之前的主邮箱；没有就不给撤销。 */
      previous: string | null
      /** 新主邮箱原来是不是曾用（设为主邮箱会顺带恢复在用，撤销时一并标回去）。 */
      wasFormer: boolean
    }) => api.setPrimaryEmail(input.contactId, input.email),
    optimistic: ({ contactId: id, email }) => [
      patchDetail(id, (current) => ({
        ...current,
        emails: current.emails.map((item) =>
          item.address === email
            ? { ...item, is_primary: true, former_at: null }
            : { ...item, is_primary: false }
        )
      }))
    ],
    errorTitle: t('contacts.toast.saveFailed'),
    onSuccess: (_result, { contactId: id, email, previous, wasFormer }, { undo }) => {
      void invalidate()
      const title = t('contacts.toast.primary', { email })
      if (previous === null) {
        toastSuccess(title)
        return
      }
      offerUndo({
        title,
        detail: t('contacts.toast.primaryWas', { email: previous }),
        undo: () =>
          undo(async () => {
            await api.setPrimaryEmail(id, previous)
            if (wasFormer) await api.setEmailFormer(id, email, true)
            void invalidate()
          })
      })
    }
  })
  const setFormer = useOptimisticMutation({
    mutationFn: (input: { contactId: number; email: string; former: boolean }) =>
      api.setEmailFormer(input.contactId, input.email, input.former),
    optimistic: ({ contactId: id, email, former }) => [
      patchDetail(id, (current) => ({
        ...current,
        emails: current.emails.map((item) =>
          item.address === email ? { ...item, former_at: former ? Date.now() : null } : item
        )
      }))
    ],
    errorTitle: t('contacts.toast.saveFailed'),
    onSuccess: (_result, { contactId: id, email, former }, { undo }) => {
      void invalidate()
      offerUndo({
        title: t(former ? 'contacts.toast.former' : 'contacts.toast.unformer'),
        undo: () =>
          undo(async () => {
            await api.setEmailFormer(id, email, !former)
            void invalidate()
          })
      })
    }
  })

  if (!detail) {
    if (detailQuery.isPending) {
      return (
        <div className="relative h-full min-h-0">
          <ContactDetailSkeleton />
          {/* 骨架整块对读屏隐藏，返回按钮叠在它空着的操作条上。 */}
          {showBack ? (
            <div className={cn(DOSSIER_BAR_CLASS, 'absolute inset-x-0 top-0')}>
              <BackButton onBack={onBack} />
            </div>
          ) : null}
        </div>
      )
    }
    const code = asWriteError(detailQuery.error).code
    return (
      <DetailNotice showBack={showBack} onBack={onBack}>
        {code === 'E_CONTACT_NOT_FOUND' || code === 'E_NOT_FOUND' ? (
          <EmptyState
            fill
            icon={<ContactRoundIcon size={20} />}
            title={t('contacts.detail.gone')}
            hint={t('contacts.detail.goneHint')}
            action={
              <Button variant="secondary" size="sm" onClick={onBack}>
                {t('contacts.detail.backToList')}
              </Button>
            }
          />
        ) : (
          <QueryErrorState
            fill
            title={t('contacts.detail.loadFailed')}
            error={detailQuery.error}
            onRetry={() => void detailQuery.refetch()}
          />
        )}
      </DetailNotice>
    )
  }

  // 后端照常返回已合并的记录；当成普通档案展示，改的就是一条没人再看的数据。
  const mergedInto = detail.merged_into
  if (mergedInto != null) {
    return (
      <DetailNotice showBack={showBack} onBack={onBack}>
        <EmptyState
          fill
          icon={<ContactRoundIcon size={20} />}
          title={t('contacts.detail.merged')}
          hint={detail.display_name ?? detail.emails[0]?.address}
          action={
            <Button variant="secondary" size="sm" onClick={() => openContact(mergedInto)}>
              {t('contacts.detail.openMerged')}
            </Button>
          }
        />
      </DetailNotice>
    )
  }

  const locks = detail.identity_locks
  const primaryEmail =
    detail.emails.find((email) => email.is_primary)?.address ?? detail.emails[0]?.address ?? null
  const bare = !detail.display_name
  const localPart = primaryEmail?.split('@')[0] ?? '—'
  // WP6 职务旁路（原型 `DossierHead` :12-13）：身份字段没有职务、而画像推断出一个时，
  // 副行用推断值补位并挂 AI 标记 —— 🔒 只是**显示**旁路，不写身份字段（写入的唯一路径
  // 是画像卡建议值区的「采纳」）。
  const inferredRoleTitle =
    detail.role_title == null ? (detail.profile.document?.role_title ?? null) : null
  // 原型 `DossierHead` 的 `[...new Set([...])]`：组织/部门/职务重复时只留一份。
  const subtitleParts = [
    ...new Set(
      [detail.organization, detail.department, detail.role_title ?? inferredRoleTitle].filter(
        Boolean
      )
    )
  ]
  const rowLike: ContactGovernanceTarget = {
    id: detail.id,
    display_name: detail.display_name,
    kind: detail.kind,
    is_self: detail.is_self,
    hidden_at: detail.hidden_at,
    primary_email: primaryEmail
  }

  const nameDraft = nameEditing ? nameField.draft : null
  const startNameEdit = (): void => {
    nameField.edit(nameField.draft?.text ?? detail.display_name ?? '')
    setNameEditing(true)
  }

  const compose = (): void => {
    openNewCompose(primaryEmail ?? undefined)
    if (primaryEmail) toastSuccess(t('contacts.toast.composePrefill', { email: primaryEmail }))
  }
  // WP5「写邮件并抄送上级」：收件人 = TA、抄送 = TA 的上级。上级主邮箱直接取
  // `detail.manager`（同 `ContactOrgSection` 的抄送钮），不为它再取一次详情。
  const composeCc = (): void => {
    const manager = detail.manager
    if (!manager) return
    openNewCompose(
      primaryEmail ?? undefined,
      manager.primary_email ? [manager.primary_email] : undefined
    )
    if (primaryEmail) toastSuccess(t('contacts.toast.composePrefill', { email: primaryEmail }))
  }

  const headMenuItems = contactMenuItems(t, {
    contact: rowLike,
    isKeyTarget: true,
    onCompose: compose,
    onComposeCc: detail.manager ? composeCc : undefined,
    onSetKind: (kind) => actions.onSetKind(rowLike, kind),
    onToggleSelf: () => actions.onToggleSelf(rowLike),
    onToggleHidden: () => actions.onToggleHidden(rowLike),
    onMerge: onMergeRequest
  })

  return (
    <div className="flex h-full min-h-0 flex-col" inert={leaving}>
      {leaving ? null : (
        <>
          <ContactActionKeys
            onCompose={compose}
            onToggleHidden={() => actions.onToggleHidden(rowLike)}
            onMerge={onMergeRequest}
          />
          <ContactPaletteCommands
            name={detail.display_name ?? primaryEmail ?? '—'}
            hidden={detail.hidden_at != null}
            nameLocked={locks.display_name != null}
            onCompose={compose}
            onToggleHidden={() => actions.onToggleHidden(rowLike)}
            onMerge={onMergeRequest}
            onToggleNameLock={() => lock('display_name', locks.display_name == null)}
          />
        </>
      )}
      <div className={DOSSIER_BAR_CLASS}>
        {showBack ? <BackButton onBack={onBack} /> : null}
        <Button type="button" onClick={compose}>
          <SquarePenIcon />
          {t('contacts.action.compose')}
        </Button>
        {teamsEnabled &&
          (teamsActivityQ.data?.oneOnOneConversationId ||
            teamsActivityQ.data?.primaryMri ||
            primaryEmail) && (
            <Button
              type="button"
              variant="ghost"
              data-testid="contact-teams-dm-btn"
              pending={openTeamsChatMutation.isPending}
              onClick={() =>
                openTeamsChatMutation.mutate({
                  existingConvId: teamsActivityQ.data?.oneOnOneConversationId ?? null,
                  primaryMri: teamsActivityQ.data?.primaryMri ?? null,
                  email: primaryEmail,
                  displayName: detail.display_name
                })
              }
            >
              <MessageSquareIcon />
              <span>{t('contacts.action.teamsChat')}</span>
            </Button>
          )}
        <div className="relative">
          <HoverTip asChild text={t('contacts.row.more')} side="bottom">
            <Button
              ref={headMenuRef}
              type="button"
              variant="ghost"
              size="icon"
              aria-label={t('contacts.row.more')}
              onClick={() => setHeadMenuOpen((open) => !open)}
              className={cn(headMenuOpen && 'bg-ink-3')}
            >
              <EllipsisIcon />
            </Button>
          </HoverTip>
          <Popmenu
            open={headMenuOpen}
            onClose={() => setHeadMenuOpen(false)}
            ariaLabel={t('contacts.row.more')}
            items={headMenuItems}
            triggerRef={headMenuRef}
            align="start"
            width={220}
            maxHeight={320}
          />
        </div>
        <span className="flex-1" />
        <BackToPerson contactId={contactId} />
      </div>

      <div className={DOSSIER_HEAD_CLASS}>
        <div className="flex items-start gap-3.5">
          <Monogram
            displayName={detail.display_name}
            primaryEmail={primaryEmail}
            kind={detail.kind}
            size={DOSSIER_AVATAR_SIZE}
          />
          <div className="min-w-0 flex-1">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {nameDraft !== null && nameDraft.status !== 'saving' ? (
                <>
                  <Input
                    autoFocus={nameDraft.status === 'editing'}
                    aria-label={t('contacts.field.name')}
                    value={nameDraft.text}
                    onChange={(event) => nameField.edit(event.target.value)}
                    onBlur={nameField.commit}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                        // 焦点马上回到按钮上，不拦下来，同一次回车会把它再点开。
                        event.preventDefault()
                        returnNameFocus.current = true
                        nameField.commit()
                      }
                      if (event.key === 'Escape') {
                        returnNameFocus.current = true
                        nameField.discard()
                      }
                    }}
                    className="-ml-1.5 min-w-0 max-w-[420px] flex-1 px-1.5 text-xl font-semibold"
                  />
                  {nameDraft.status === 'failed' ? (
                    <UnsavedMark onRetry={nameField.commit} />
                  ) : null}
                </>
              ) : (
                <HoverTip asChild text={t('contacts.detail.editHint')}>
                  <Button
                    ref={nameRef}
                    type="button"
                    variant="ghost"
                    onClick={startNameEdit}
                    className="-ml-1.5 min-w-0 px-1.5 text-xl font-semibold text-ink-fg"
                  >
                    <span className="truncate">{bare ? localPart : detail.display_name}</span>
                  </Button>
                </HoverTip>
              )}
              {/* 正式名和常用名不同时才出。 */}
              {!bare && detail.formal_name && detail.formal_name !== detail.display_name ? (
                <span className="shrink-0 text-aux text-ink-fg-2">{detail.formal_name}</span>
              ) : null}
              <GenderPip gender={detail.gender} size={14} />
              {locks.display_name != null ? (
                <LockPill locked onToggle={() => lock('display_name', false)} />
              ) : null}
              {detail.is_self ? <SelfPip /> : null}
              <KindPip kind={detail.kind} />
              {detail.hidden_at != null ? <HiddenPip /> : null}
            </div>
            {bare ? (
              <div className="flex min-w-0 flex-wrap items-center gap-2 text-aux text-ink-fg-1">
                <span className="truncate">{primaryEmail}</span>
                <ContactPip>{t('contacts.detail.bareOnly')}</ContactPip>
                <Button type="button" variant="link" onClick={startNameEdit} className="h-5 px-0">
                  {t('contacts.detail.addName')}
                </Button>
              </div>
            ) : (
              <div className="flex min-w-0 flex-wrap items-center gap-x-2 text-aux text-ink-fg-1">
                <span className="truncate">
                  {[
                    ...(subtitleParts.length > 0 ? subtitleParts : [primaryEmail]),
                    detail.function ? t(`contacts.fn.${detail.function}`) : null,
                    detail.seniority ? t(`contacts.level.${detail.seniority}`) : null
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
                {inferredRoleTitle ? <AiMark>{t('contacts.profile.aiRole')}</AiMark> : null}
              </div>
            )}
            <div className={DOSSIER_STATS_CLASS}>
              {[
                t('contacts.stat.exchange', { n: detail.mail_count, sent: detail.sent_to_count }),
                detail.first_seen_at != null && detail.last_seen_at != null
                  ? t('contacts.stat.since', {
                      date: fmtContactMonth(detail.first_seen_at, locale),
                      ago: formatMatterAgo(detail.last_seen_at, now, locale)
                    })
                  : null
              ]
                .filter(Boolean)
                .join(' · ')}
            </div>
          </div>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-none [container-type:inline-size]">
        {detail.hidden_at != null ? (
          <Surface className="mx-3 mt-3 flex items-center gap-3 px-3 py-2">
            <span className="min-w-0 flex-1 text-aux text-ink-fg-1">
              {t('contacts.detail.hiddenNotice')}
            </span>
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => actions.onToggleHidden(rowLike)}
            >
              {t('contacts.action.unhide')}
            </Button>
          </Surface>
        ) : null}
        <div className="flex max-w-[1120px] flex-col gap-6 px-6 pb-14 pt-4 [@container_(min-width:820px)]:grid [@container_(min-width:820px)]:grid-cols-[minmax(0,1fr)_300px] [@container_(min-width:820px)]:gap-10">
          <div className="flex min-w-0 flex-col gap-6">
            {detail.kind !== 'person' ? (
              <Surface className="-mx-3 flex items-center gap-3 px-3 py-2">
                <span className="min-w-0 flex-1 text-aux text-ink-fg-1">
                  {t('contacts.profile.notPerson', { kind: t(`contacts.kind.${detail.kind}`) })}
                </span>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => actions.onSetKind(rowLike, 'person')}
                >
                  {t('contacts.action.kindPerson')}
                </Button>
              </Surface>
            ) : (
              <ContactProfileCard
                contactId={contactId}
                profile={detail.profile}
                mailCount={detail.mail_count}
              />
            )}
            {detail.kind === 'person' ? <ContactOrgSection detail={detail} /> : null}
            <ContactMatterList contactId={contactId} />
            <ContactMailList
              contactId={contactId}
              direction={mailDirection}
              onDirectionChange={setMailDirection}
            />
            <ContactTeamsList contactId={contactId} />
          </div>

          <aside className="flex min-w-0 flex-col gap-6">
            <section>
              <SecHead title={t('contacts.section.emails')} count={detail.emails.length} />
              <div>
                {detail.emails.map((email) => (
                  <EmailAnchorRow
                    key={email.address}
                    email={email}
                    locale={locale}
                    onSetPrimary={(address) =>
                      setPrimary.mutate({
                        contactId,
                        email: address,
                        previous: detail.emails.find((item) => item.is_primary)?.address ?? null,
                        wasFormer: email.former_at != null
                      })
                    }
                    onSetFormer={(address, former) =>
                      setFormer.mutate({ contactId, email: address, former })
                    }
                  />
                ))}
              </div>
            </section>

            <section>
              <SecHead title={t('contacts.section.identity')} />
              <div>
                <FieldRow
                  contactId={contactId}
                  field="display_name"
                  editedElsewhere={nameEditing}
                  value={detail.display_name}
                  locked={locks.display_name != null}
                  onSave={(next) => saveText(contactId, { display_name: next })}
                  onToggleLock={() => lock('display_name', locks.display_name == null)}
                />
                <FieldRow
                  contactId={contactId}
                  field="formal_name"
                  value={detail.formal_name}
                  locked={locks.formal_name != null}
                  onSave={(next) => saveText(contactId, { formal_name: next })}
                  onToggleLock={() => lock('formal_name', locks.formal_name == null)}
                />
                <FieldRow
                  contactId={contactId}
                  field="organization"
                  value={detail.organization}
                  locked={locks.organization != null}
                  onSave={(next) => saveText(contactId, { organization: next })}
                  onToggleLock={() => lock('organization', locks.organization == null)}
                />
                <FieldRow
                  contactId={contactId}
                  field="department"
                  value={detail.department}
                  locked={locks.department != null}
                  onSave={(next) => saveText(contactId, { department: next })}
                  onToggleLock={() => lock('department', locks.department == null)}
                />
                <FieldRow
                  contactId={contactId}
                  field="role_title"
                  value={detail.role_title}
                  locked={locks.role_title != null}
                  onSave={(next) => saveText(contactId, { role_title: next })}
                  onToggleLock={() => lock('role_title', locks.role_title == null)}
                />
                <FieldRow
                  contactId={contactId}
                  field="phone"
                  value={detail.phone}
                  locked={locks.phone != null}
                  onSave={(next) => saveText(contactId, { phone: next })}
                  onToggleLock={() => lock('phone', locks.phone == null)}
                />
                <EnumRow
                  field="function"
                  value={detail.function}
                  values={CONTACT_FUNCTION_VALUES}
                  locked={locks.function != null}
                  labelOf={(value) => t(`contacts.fn.${value}`)}
                  onSave={(next) => choose({ function: next as never })}
                  onToggleLock={() => lock('function', locks.function == null)}
                />
                <EnumRow
                  field="seniority"
                  value={detail.seniority}
                  values={CONTACT_SENIORITY_VALUES}
                  locked={locks.seniority != null}
                  labelOf={(value) => t(`contacts.level.${value}`)}
                  onSave={(next) => choose({ seniority: next as never })}
                  onToggleLock={() => lock('seniority', locks.seniority == null)}
                />
                {/* 未设置 = 传 null（后端 NULL 即未知）——「清空」和「没选过」是同一件事。 */}
                <GenderRow value={detail.gender} onChange={(next) => choose({ gender: next })} />
              </div>
            </section>

            <section>
              <SecHead
                title={t('contacts.section.notes')}
                right={
                  notesField.draft?.status === 'failed' ? (
                    <UnsavedMark onRetry={notesField.commit} />
                  ) : (
                    <span className="shrink-0 text-aux text-ink-fg-2">
                      {t('contacts.section.notesHint')}
                    </span>
                  )
                }
              />
              <textarea
                aria-label={t('contacts.section.notes')}
                value={notesField.draft?.text ?? detail.notes ?? ''}
                onChange={(event) => notesField.edit(event.target.value)}
                onBlur={notesField.commit}
                className="input-surface min-h-[72px] w-full resize-y rounded-[var(--r-ctl)] border border-ink-border px-2.5 py-2 text-aux text-ink-fg transition-colors duration-fast ease-standard focus-visible:border-coral/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
              />
            </section>

            {detail.name_variants.length > 0 ? (
              <section>
                <SecHead title={t('contacts.field.variants')} />
                <p className="text-aux text-ink-fg-1">{detail.name_variants.join(' · ')}</p>
                <p className="mt-1 text-aux text-ink-fg-2">{t('contacts.field.variantsHint')}</p>
              </section>
            ) : null}
          </aside>
        </div>
      </div>
    </div>
  )
}

/** 换人时先留着上一个人的画面：新档案读出来就换，过了 200ms 还没好才换成骨架。 */
function ContactDetailSwitch(props: ContactDetailProps): React.ReactElement {
  const { contactId } = props
  const [mailDirection, setMailDirection] = useState<ContactMailDirection>('all')
  const [shownId, setShownId] = useState(contactId)
  // 档案、邮件和事项在这里一起发，不等档案先回来；子组件用同一个 key，不会多发请求。
  const ready = !useContactDetail(contactId, true).isPending
  useContactMails(contactId, mailDirection)
  useContactMatters(contactId, true)
  useContactTeamsActivity(contactId, useTeamsEnabled())
  const leaving = shownId !== contactId
  if (leaving && ready) setShownId(contactId)
  useEffect(() => {
    if (!leaving) return
    const timer = window.setTimeout(() => setShownId(contactId), SWITCH_SKELETON_DELAY_MS)
    return () => window.clearTimeout(timer)
  }, [contactId, leaving])
  return (
    <ContactDetailView
      {...props}
      contactId={shownId}
      leaving={leaving}
      mailDirection={mailDirection}
      setMailDirection={setMailDirection}
    />
  )
}

/** 🔴 `memo` 不是装饰（task 08-20 P1-6）：这棵树上千行，而它的 props 全部来自
 *  `ContactsWorkspace` —— 那边每敲一个搜索字符 / 每次任意 state 变动都会重渲染一遍。
 *  props 侧的配套在调用方：`actions` 与两个回调都已是稳定引用，否则 memo 恒失效。 */
export const ContactDetail = memo(ContactDetailSwitch)
