// 人物档案页（设计 §2.2）：档案头（含裸邮箱降级 D8 + 就地改名落锁 + WP6「职务由画像
// 推断」旁路）→ 画像卡（WP6 `ContactProfileCard`：完整态 + 四空态；robot/list 换一行
// 说明）→ 身份信息（邮箱锚点主/曾用 + 字段行点击即编辑 + 枚举 chips + 锁 pill + 手记 +
// 名字变体）→ 关联邮件（角色过滤 + 加载更多）→ 关联事项。
// 危险操作全收进「更多操作」菜单（🔒 不放行内悬浮危险钮）；「合并」不渲染（WP3）。

import { memo, useRef, useState, type RefObject } from 'react'
import { useMutation } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import { ChevronLeft, EyeOff, MessageSquare, MoreHorizontal, UsersRound } from 'lucide-react'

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
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Popmenu, type PopmenuItem } from '@shared/components/ui/Popmenu'
import { useRegisterPaletteCommands } from '@shared/components/command/registerPaletteCommands'
import { useKeymapAction } from '@shared/hooks/useKeymapShortcut'
import { useNowTick } from '@shared/hooks/useNowTick'
import {
  patchCache,
  useOptimisticMutation,
  type CachePatch
} from '@shared/hooks/useOptimisticMutation'
import { cn } from '@shared/lib/cn'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { asWriteError } from '@shared/lib/ipcErrors'
import { offerUndo } from '@shared/lib/deferredCommit'
import { formatMatterAgo } from '@shared/lib/matterDerive'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { openNewCompose } from '@shared/state/compose-new'
import { useTeamsWorkspace } from '@shared/state/teams'
import { toastSuccess } from '@shared/state/toast'

import { ContactOrgSection } from './ContactOrgSection'
import { ContactProfileCard } from './ContactProfileCard'
import type { ContactGovernanceTarget, ContactRowActions } from './ContactRow'
import { ContactDetailSkeleton } from './ContactSkeleton'
import { useContactDraft } from './contactDrafts'
import { FIELD_LABEL_KEY, fmtContactMonth } from './contactFields'
import { DOSSIER_AVATAR_SIZE, DOSSIER_HEAD_CLASS, DOSSIER_STATS_CLASS } from './dossierHead'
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
  TwoWayBar,
  UnsavedMark
} from './parts'
import { ContactActionKeys } from './detail/ContactActionKeys'
import {
  ContactMailList,
  ContactMatterList,
  ContactTeamsList
} from './detail/ContactActivityLists'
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

function BackButton({
  onBack,
  className
}: {
  onBack?: () => void
  className?: string
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <HoverTip asChild text={t('contacts.detail.backToList')}>
      <button
        type="button"
        onClick={onBack}
        aria-label={t('contacts.detail.backToList')}
        className={cn(
          'grid size-7 shrink-0 place-items-center rounded-[var(--r-ctl)] text-ink-fg-2 transition-colors duration-fast ease-standard hover:bg-ink-fg/[0.08] hover:text-ink-fg',
          className
        )}
      >
        <ChevronLeft size={16} />
      </button>
    </HoverTip>
  )
}

/** 从上级 / 下级 / 同事卡跳过来时，回到来处的入口（⌘[ 或 ⌥←）。不是这样过来的不显示。
 *  按键只在焦点在档案里（或落在空白处）时响应：焦点在弹窗、抽屉或左侧清单里时不往回跳。 */
function BackToPerson({
  contactId,
  rootRef
}: {
  contactId: number
  rootRef: RefObject<HTMLElement | null>
}): React.ReactElement | null {
  const { t } = useTranslation()
  const last = useContactNavigation((state) => state.trail.at(-1))
  const back = useContactNavigation((state) => state.back)
  const fromId = last?.to === contactId ? last.from : null
  // 刚看过的人，档案还在缓存里。
  const from = useContactDetail(fromId, fromId !== null).data
  useKeymapAction('contactsBack', back, { enabled: fromId !== null, root: rootRef })
  if (fromId === null) return null
  const name =
    from?.display_name ??
    from?.emails.find((email) => email.is_primary)?.address ??
    from?.emails[0]?.address ??
    '…'
  const label = t('contacts.detail.backToPerson', { name })
  return (
    <HoverTip text={label} shortcut="contactsBack">
      <button
        type="button"
        onClick={back}
        className="inline-flex min-w-0 max-w-[160px] items-center gap-1 rounded-[var(--r-ctl)] px-1.5 py-1 text-aux text-ink-fg-2 transition-colors duration-fast ease-standard hover:bg-ink-fg/[0.06] hover:text-ink-fg"
      >
        <ChevronLeft size={13} aria-hidden className="shrink-0" />
        <span className="truncate">{label}</span>
      </button>
    </HoverTip>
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
        <div className={DOSSIER_HEAD_CLASS}>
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
  onMergeRequest
}: ContactDetailProps): React.ReactElement {
  const { t, i18n } = useTranslation()
  const navigate = useNavigate()
  const locale = i18n.language || 'zh-CN'
  const exchangeMetaCls = useCjkMonoSwap('font-mono text-meta', 'text-aux')
  const api = useContactsApi()
  const teamsEnabled = useTeamsEnabled()
  const invalidate = useInvalidateContact()
  const detailQuery = useContactDetail(contactId, true)
  const detail = detailQuery.data
  // 常驻详情可能开一整天，「X 分钟前」要跟着走。
  const now = useNowTick()
  const [mailDirection, setMailDirection] = useState<ContactMailDirection>('all')

  // 🔴 waterfall 拆解（task 08-20 P0-3）：关联邮件 / 关联事项这两条查询在**早返回之前**声明
  //   —— 它们原先只挂在下方的两个子组件上，而那两个组件在 `!detail` 时根本没被渲染，于是
  //   「detail 到达」成了它们的发车信号（首屏 4 跳的最后一跳）。声明到这里之后三条并发。
  //   子组件用同一 queryKey 各自再声明一次，react-query 按 key 去重 ⇒ 请求数不变。
  useContactMails(contactId, mailDirection)
  useContactMatters(contactId, true)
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
  const dossierRef = useRef<HTMLDivElement>(null)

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
          <ContactDetailSkeleton showBack={showBack} />
          {/* 骨架整块对读屏隐藏，返回按钮叠在它给按钮留的空位上（左 22px、上 16 + 6px）。 */}
          {showBack ? (
            <BackButton onBack={onBack} className="absolute left-[22px] top-[22px]" />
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
            icon={<UsersRound size={20} strokeWidth={1.5} />}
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
          icon={<UsersRound size={20} strokeWidth={1.5} />}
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

  const headMenuItems: PopmenuItem[] = [
    {
      kind: 'action',
      id: 'compose',
      label: t('contacts.action.compose'),
      shortcutId: 'contactsCompose',
      onSelect: compose
    },
    // 有上级才出这一项（可用性判据 = detail.manager）。
    ...(detail.manager
      ? ([
          {
            kind: 'action',
            id: 'compose-cc',
            label: t('contacts.org.composeCc'),
            onSelect: composeCc
          }
        ] satisfies PopmenuItem[])
      : []),
    { kind: 'separator', id: 'sep-compose' },
    ...(['robot', 'list', 'person'] as const)
      .filter((kind) => kind !== detail.kind)
      .map(
        (kind): PopmenuItem => ({
          kind: 'action',
          id: `kind-${kind}`,
          label: t(
            kind === 'robot'
              ? 'contacts.action.kindRobot'
              : kind === 'list'
                ? 'contacts.action.kindList'
                : 'contacts.action.kindPerson'
          ),
          onSelect: () => actions.onSetKind(rowLike, kind)
        })
      ),
    {
      kind: 'action',
      id: 'self',
      label: t(detail.is_self ? 'contacts.action.unmarkSelf' : 'contacts.action.markSelf'),
      onSelect: () => actions.onToggleSelf(rowLike)
    },
    {
      kind: 'action',
      id: 'hide',
      label: t(detail.hidden_at != null ? 'contacts.action.unhide' : 'contacts.action.hide'),
      shortcutId: 'contactsHide',
      onSelect: () => actions.onToggleHidden(rowLike)
    },
    ...(onMergeRequest
      ? ([
          { kind: 'separator', id: 'sep-merge' },
          {
            kind: 'action',
            id: 'merge',
            label: t('contacts.action.merge'),
            shortcutId: 'contactsMerge',
            onSelect: () => onMergeRequest()
          }
        ] satisfies PopmenuItem[])
      : [])
  ]

  return (
    <div ref={dossierRef} className="flex h-full min-h-0 flex-col">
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
      {/* ── 档案头（原型 `DossierHead`：不随内容滚动，下方一条分界线）── */}
      <div className={DOSSIER_HEAD_CLASS}>
        <div className="flex items-start gap-3.5">
          {showBack ? <BackButton onBack={onBack} className="mt-1.5" /> : null}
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
                  <input
                    autoFocus={nameDraft.status === 'editing'}
                    aria-label={t('contacts.field.name')}
                    value={nameDraft.text}
                    onChange={(event) => nameField.edit(event.target.value)}
                    onBlur={nameField.commit}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                        nameField.commit()
                      }
                      if (event.key === 'Escape') nameField.discard()
                    }}
                    className="h-8 min-w-0 flex-1 rounded-[var(--r-ctl)] border border-coral/50 bg-ink-1 px-2 text-[18px] font-semibold text-ink-fg outline-none"
                  />
                  {nameDraft.status === 'failed' ? (
                    <UnsavedMark onRetry={nameField.commit} />
                  ) : null}
                </>
              ) : (
                <HoverTip asChild text={t('contacts.detail.editHint')}>
                  <button
                    type="button"
                    onClick={startNameEdit}
                    className={cn(
                      'min-w-0 truncate rounded-[var(--r-ctl)] text-left text-[22px] font-semibold leading-tight tracking-[-0.02em] text-ink-fg transition-colors duration-fast ease-standard hover:bg-ink-fg/[0.04]',
                      bare && 'italic'
                    )}
                  >
                    {bare ? localPart : detail.display_name}
                  </button>
                </HoverTip>
              )}
              {/* 英文名与姓名同一行（原型 `DossierHead`），且与常用名不同时才出。 */}
              {!bare && detail.formal_name && detail.formal_name !== detail.display_name ? (
                <span className="shrink-0 text-aux text-ink-fg-2">{detail.formal_name}</span>
              ) : null}
              {/* 性别贴着名字（是名字的属性），排在状态 pip 之前；档案头字号大一号。 */}
              <GenderPip gender={detail.gender} size={13} />
              {locks.display_name != null ? (
                <LockPill
                  locked
                  onToggle={() => lock('display_name', false)}
                />
              ) : null}
              {detail.is_self ? <SelfPip /> : null}
              <KindPip kind={detail.kind} />
              {detail.hidden_at != null ? <HiddenPip /> : null}
            </div>
            {bare ? (
              <div className="mt-[5px] flex min-w-0 flex-wrap items-center gap-[7px]">
                <span className="truncate font-mono text-meta text-ink-fg-1">{primaryEmail}</span>
                <ContactPip>{t('contacts.detail.bareOnly')}</ContactPip>
                <button
                  type="button"
                  onClick={startNameEdit}
                  className="shrink-0 text-aux text-coral transition-opacity duration-fast ease-standard hover:opacity-80"
                >
                  {t('contacts.detail.addName')}
                </button>
              </div>
            ) : (
              <div className="mt-[5px] flex min-w-0 flex-wrap items-center gap-[7px]">
                <span className="truncate text-body text-ink-fg-1">
                  {subtitleParts.length > 0 ? subtitleParts.join(' · ') : (primaryEmail ?? '')}
                </span>
                {inferredRoleTitle ? <AiMark>{t('contacts.profile.aiRole')}</AiMark> : null}
                {detail.function || detail.seniority ? (
                  <ContactPip>
                    {[
                      detail.function ? t(`contacts.fn.${detail.function}`) : null,
                      detail.seniority ? t(`contacts.level.${detail.seniority}`) : null
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </ContactPip>
                ) : null}
              </div>
            )}
            {/* 统计与双向条并排一行（原型：数字 + 条 + 起止时间同一行）。 */}
            <div className={DOSSIER_STATS_CLASS}>
              <span className="flex items-center gap-1.5">
                <span className={cn('whitespace-nowrap tabular-nums text-ink-fg-1', exchangeMetaCls)}>
                  {t('contacts.stat.exchange', {
                    n: detail.mail_count,
                    sent: detail.sent_to_count
                  })}
                </span>
                <TwoWayBar sent={detail.sent_to_count} total={detail.mail_count} className="w-11" />
              </span>
              {detail.first_seen_at != null && detail.last_seen_at != null ? (
                <span className="text-aux text-ink-fg-3">
                  {t('contacts.stat.since', {
                    date: fmtContactMonth(detail.first_seen_at, locale),
                    ago: formatMatterAgo(detail.last_seen_at, now, locale)
                  })}
                </span>
              ) : null}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <BackToPerson contactId={contactId} rootRef={dossierRef} />
            {teamsEnabled &&
              (teamsActivityQ.data?.oneOnOneConversationId ||
                teamsActivityQ.data?.primaryMri ||
                primaryEmail) && (
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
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
                  className="h-7 gap-1 px-2.5 text-aux"
                >
                  <MessageSquare size={12} className="text-coral" aria-hidden="true" />
                  <span>{t('contacts.action.teamsChat')}</span>
                </Button>
              )}
            <button
              type="button"
              onClick={compose}
              className="rounded-[var(--r-ctl)] border border-coral/30 bg-coral/10 px-3 py-1 text-aux font-medium text-coral transition-colors duration-fast ease-standard hover:bg-coral/[0.17]"
            >
              {t('contacts.action.compose')}
            </button>
            <div className="relative">
              <HoverTip asChild text={t('contacts.row.more')}>
                <button
                  ref={headMenuRef}
                  type="button"
                  aria-label={t('contacts.row.more')}
                  onClick={() => setHeadMenuOpen((open) => !open)}
                  className="grid size-7 place-items-center rounded-[var(--r-ctl)] text-ink-fg-2 transition-colors duration-fast ease-standard hover:bg-ink-fg/[0.08] hover:text-ink-fg"
                >
                  <MoreHorizontal size={14} />
                </button>
              </HoverTip>
              <Popmenu
                open={headMenuOpen}
                onClose={() => setHeadMenuOpen(false)}
                ariaLabel={t('contacts.row.more')}
                items={headMenuItems}
                triggerRef={headMenuRef}
                align="end"
                width={220}
                // 满配 9 行（7 项 + 2 分隔线）≈ 290px，刚过基座默认的 288px 上限 ——
                // 不抬就为 2px 多出一条内滚。真放不下时基座仍按「面板顶到视口底」二次夹取。
                maxHeight={320}
              />
            </div>
          </div>
        </div>
      </div>

      {/* ── 滚动区（原型：`18px 22px 60px` + 块间 24px + 内容宽 820）── */}
      <div className="min-h-0 flex-1 overflow-y-auto scrollbar-none">
        <div className="mx-auto flex max-w-[820px] flex-col gap-6 px-[22px] pb-14 pt-[18px]">
          {/* 已隐藏说明条 */}
          {detail.hidden_at != null ? (
            <div className="flex items-center gap-2.5 rounded-[var(--r-row)] border border-ink-border bg-ink-fg/[0.03] px-3 py-2">
              <EyeOff size={13} aria-hidden className="shrink-0 text-ink-fg-2" />
              <span className="min-w-0 flex-1 text-aux text-ink-fg-1">
                {t('contacts.detail.hiddenNotice')}
              </span>
              <button
                type="button"
                onClick={() => actions.onToggleHidden(rowLike)}
                className="shrink-0 rounded-[var(--r-ctl)] px-2 py-1 text-aux text-ink-fg-1 transition-colors duration-fast ease-standard hover:bg-ink-fg/[0.06]"
              >
                {t('contacts.action.unhide')}
              </button>
            </div>
          ) : null}

          {/* ── 画像卡（WP6：完整态 + 四空态；非人换一行说明）── */}
          {detail.kind !== 'person' ? (
            <div className="flex items-center gap-2.5 rounded-[var(--r-card)] border border-dashed border-ink-border bg-ink-fg/[0.02] px-3.5 py-3 text-meta text-ink-fg-1">
              <span className="min-w-0 flex-1">
                {t('contacts.profile.notPerson', { kind: t(`contacts.kind.${detail.kind}`) })}
              </span>
              <button
                type="button"
                onClick={() => actions.onSetKind(rowLike, 'person')}
                className="shrink-0 rounded-[var(--r-ctl)] px-2 py-1 text-aux text-ink-fg-1 transition-colors duration-fast ease-standard hover:bg-ink-fg/[0.06]"
              >
                {t('contacts.action.kindPerson')}
              </button>
            </div>
          ) : (
            <ContactProfileCard
              contactId={contactId}
              profile={detail.profile}
              mailCount={detail.mail_count}
            />
          )}

          {/* ── 身份信息 ── */}
          <section>
            <SecHead title={t('contacts.section.emails')} count={detail.emails.length} />
            <div className="space-y-1.5">
              {detail.emails.map((email) => (
                <EmailAnchorRow
                  key={email.address}
                  email={email}
                  locale={locale}
                  onSetPrimary={(address) =>
                    setPrimary.mutate({
                      contactId,
                      email: address,
                      previous:
                        detail.emails.find((item) => item.is_primary)?.address ?? null,
                      wasFormer: email.former_at != null
                    })
                  }
                  onSetFormer={(address, former) =>
                    setFormer.mutate({ contactId, email: address, former })
                  }
                />
              ))}
            </div>

            <SecHead
              className="mt-5"
              title={t('contacts.section.identity')}
              right={
                <span className="shrink-0 text-aux text-ink-fg-3">
                  {t('contacts.detail.editHint')}
                </span>
              }
            />
            <div className="divide-y divide-ink-border-soft">
              <FieldRow
                contactId={contactId}
                field="display_name"
                editedElsewhere={nameEditing}
                value={detail.display_name}
                locked={locks.display_name != null}
                onSave={(next) => saveText(contactId, { display_name: next })}
                onToggleLock={() =>
                  lock('display_name', locks.display_name == null)
                }
              />
              <FieldRow
                contactId={contactId}
                field="formal_name"
                value={detail.formal_name}
                locked={locks.formal_name != null}
                onSave={(next) => saveText(contactId, { formal_name: next })}
                onToggleLock={() =>
                  lock('formal_name', locks.formal_name == null)
                }
              />
              <FieldRow
                contactId={contactId}
                field="organization"
                value={detail.organization}
                locked={locks.organization != null}
                onSave={(next) => saveText(contactId, { organization: next })}
                onToggleLock={() =>
                  lock('organization', locks.organization == null)
                }
              />
              <FieldRow
                contactId={contactId}
                field="department"
                value={detail.department}
                locked={locks.department != null}
                onSave={(next) => saveText(contactId, { department: next })}
                onToggleLock={() =>
                  lock('department', locks.department == null)
                }
              />
              <FieldRow
                contactId={contactId}
                field="role_title"
                value={detail.role_title}
                locked={locks.role_title != null}
                onSave={(next) => saveText(contactId, { role_title: next })}
                onToggleLock={() =>
                  lock('role_title', locks.role_title == null)
                }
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
                onToggleLock={() =>
                  lock('function', locks.function == null)
                }
              />
              <EnumRow
                field="seniority"
                value={detail.seniority}
                values={CONTACT_SENIORITY_VALUES}
                locked={locks.seniority != null}
                labelOf={(value) => t(`contacts.level.${value}`)}
                onSave={(next) => choose({ seniority: next as never })}
                onToggleLock={() =>
                  lock('seniority', locks.seniority == null)
                }
              />
              {/* 未设置 = 传 null（后端 NULL 即未知）——「清空」和「没选过」是同一件事。 */}
              <GenderRow
                value={detail.gender}
                onChange={(next) => choose({ gender: next })}
              />
            </div>

            <SecHead
              className="mt-5"
              title={t('contacts.section.notes')}
              right={
                notesField.draft?.status === 'failed' ? (
                  <UnsavedMark onRetry={notesField.commit} />
                ) : (
                  <span className="shrink-0 text-aux text-ink-fg-3">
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
              className="min-h-[68px] w-full resize-y rounded-[var(--r-row)] border border-ink-border bg-ink-2 px-2.5 py-2 text-body leading-relaxed text-ink-fg outline-none placeholder:text-ink-fg-3 focus:border-coral/50"
            />

            {detail.name_variants.length > 0 ? (
              <div className="mt-3 flex flex-wrap items-baseline gap-x-2 gap-y-1">
                <span className="shrink-0 text-aux text-ink-fg-3">
                  {t('contacts.field.variants')}
                </span>
                {detail.name_variants.map((variant) => (
                  <span
                    key={variant}
                    className="rounded-[var(--r-ctl)] bg-ink-fg/[0.035] px-1.5 py-px text-meta text-ink-fg-2"
                  >
                    {variant}
                  </span>
                ))}
                <span className="text-aux text-ink-fg-3">
                  · {t('contacts.field.variantsHint')}
                </span>
              </div>
            ) : null}
          </section>

          {/* ── 组织关系（WP5，原型挂载序 Identity→Org→Mail）──
              🔴 task 08-14 WP-3 起 self 也渲染：owner「上下级也无法关联我」——
              「我」得能挂进汇报线，画像同理（上面那张卡不再对 self 特判）。 */}
          {detail.kind === 'person' ? <ContactOrgSection detail={detail} /> : null}

          {/* ── 关联邮件 / 关联事项 / Teams 往来 ── */}
          <ContactMailList
            contactId={contactId}
            direction={mailDirection}
            onDirectionChange={setMailDirection}
          />
          <ContactMatterList contactId={contactId} />
          <ContactTeamsList contactId={contactId} />
        </div>
      </div>
    </div>
  )
}

/** 🔴 `memo` 不是装饰（task 08-20 P1-6）：这棵树上千行，而它的 props 全部来自
 *  `ContactsWorkspace` —— 那边每敲一个搜索字符 / 每次任意 state 变动都会重渲染一遍。
 *  props 侧的配套在调用方：`actions` 与两个回调都已是稳定引用，否则 memo 恒失效。 */
export const ContactDetail = memo(ContactDetailView)
