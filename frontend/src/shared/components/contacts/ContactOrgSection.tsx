// 组织关系区（task 08-13 WP5，设计 §2.2.1 / 原型 `cdetail.jsx::OrgSection/RelChip`）。
//
// 上级人物卡（点击跳人物页 / × 解除关系 / 未设时虚线引导）→ 下级反查列表
// +「添加下级」→ 同组织同事前 6（标「自动归类」，块随 peers 空整个不渲染）。
// 🔒 只存一侧：所有写都是「改某人的 manager 字段」——「添加下级」= 对下级那行
// 调同一端点；反查由服务端投影（detail.reports）。
// `manager_src==='auto'` 的「从邮件推断」标记是 WP6 结构位（WP5 REST 恒 manual）；
// SuggestRow 上级建议随 WP6，本区不渲染。
//
// 指定上级 / 添加下级 = 轻量选人弹层（原型 `cpicker.jsx::PersonPickerModal`，
// 520px 单选；池 = person 且非 self / 非隐藏，服务端 q + density 排序）。
// 环的最终判据在服务端（set_manager 守卫），前端 taken 只做明显项（自己 / 已是下级）。

import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronRight, Pencil, Plus, Send, X, type LucideIcon } from 'lucide-react'

import type {
  ContactDetailDto,
  ContactRelPersonDto,
  ContactRowDto
} from '@shared/api/types/contact'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@shared/components/ui/dialog'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { patchCache, useOptimisticMutation } from '@shared/hooks/useOptimisticMutation'
import { offerUndo } from '@shared/lib/deferredCommit'
import { qk } from '@shared/lib/queryKeys'
import { openNewCompose } from '@shared/state/compose-new'
import { toastSuccess } from '@shared/state/toast'

import { Monogram } from './Monogram'
import { AiMark, InlineLoadError, SecHead } from './parts'
import { PersonPicker } from './PersonPicker'
import { useContactList, useContactsApi, useInvalidateContact } from './hooks'
import { useContactNavigation } from './navigation'

const SEARCH_DEBOUNCE_MS = 250
/** 弹层候选上限：无虚拟滚动，density 排序 + 服务端 q 收窄后截长尾
 *  （镜像 MergeContactsDialog 的 MERGE_CANDIDATE_CAP）。 */
const PICK_CANDIDATE_CAP = 200

/** 原型 `cui.jsx::AiMark`（sparkles + c-ai 字/10% 底/25% 边）。WP6 起签名本体上移到
 *  `parts.tsx::AiMark`（档案头的「职务由画像推断」用同一个），这里只固定文案。 */
function AutoSrcMark(): React.ReactElement {
  const { t } = useTranslation()
  return <AiMark>{t('contacts.org.autoSrc')}</AiMark>
}

function personName(person: {
  display_name: string | null
  primary_email: string | null
}): string {
  return person.display_name ?? person.primary_email?.split('@')[0] ?? '—'
}

/** 关系卡上要的那几项（列表行和档案都有），乐观写入时先拿它占位。 */
function relPersonOf(
  person: Omit<ContactRelPersonDto, 'primary_email'>,
  primaryEmail: string | null
): ContactRelPersonDto {
  return {
    id: person.id,
    display_name: person.display_name,
    formal_name: person.formal_name,
    organization: person.organization,
    role_title: person.role_title,
    kind: person.kind,
    mail_count: person.mail_count,
    primary_email: primaryEmail
  }
}

/** 子块标签行右侧的 ghost 小钮（原型 `Btn size="sm" kind="ghost" icon`）。 */
function GhostBtn({
  icon: Icon,
  label,
  onClick
}: {
  icon: LucideIcon
  label: string
  onClick(): void
}): React.ReactElement {
  return (
    <button
      type="button"
      onClick={onClick}
      className="inline-flex shrink-0 items-center gap-1 rounded-[var(--r-ctl)] px-2 py-1 text-meta text-ink-fg-1 transition-colors duration-fast ease-standard hover:bg-ink-fg/[0.06] hover:text-ink-fg"
    >
      <Icon size={12} aria-hidden />
      {label}
    </button>
  )
}

/** 虚线空态行（未设上级引导 / 还没有下级）。 */
function DashedNote({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <div className="rounded-[var(--r-row)] border border-dashed border-ink-border px-2.5 py-[7px] text-meta text-ink-fg-3">
      {children}
    </div>
  )
}

/** 关系人物卡（原型 `RelChip`）：点击跳人物页，× 解除关系（平时半透明），尾部 chevron。 */
function RelChip({
  person,
  big,
  onOpen,
  onRemove,
  removeLabel
}: {
  person: ContactRelPersonDto
  big?: boolean
  onOpen(): void
  onRemove(): void
  removeLabel: string
}): React.ReactElement {
  const sub = [person.organization, person.role_title].filter(Boolean).join(' · ')
  return (
    <div className="group/rel flex items-center gap-[9px] rounded-[var(--r-row)] border border-ink-border bg-ink-2 px-2.5 py-[7px]">
      <button
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-center gap-[9px] text-left"
      >
        <Monogram
          displayName={person.display_name}
          primaryEmail={person.primary_email}
          kind={person.kind}
          size={big ? 30 : 26}
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-body font-medium text-ink-fg">
            {personName(person)}
          </span>
          {sub ? <span className="mt-px block truncate text-meta text-ink-fg-2">{sub}</span> : null}
        </span>
      </button>
      <HoverTip text={removeLabel} className="shrink-0">
        <button
          type="button"
          aria-label={removeLabel}
          onClick={onRemove}
          className="grid size-[22px] place-items-center rounded-[var(--r-ctl)] text-ink-fg-3 opacity-40 transition-opacity duration-fast ease-standard hover:bg-ink-fg/[0.08] hover:text-ink-fg-1 focus-visible:opacity-100 group-hover/rel:opacity-100"
        >
          <X size={12} />
        </button>
      </HoverTip>
      <ChevronRight size={12} aria-hidden className="shrink-0 text-ink-fg-3" />
    </div>
  )
}

/** 轻量选人弹层（原型 `PersonPickerModal` 520px 单选）。sub 两句无 i18n key
 *  （零新增纪律）→ title-only。 */
function PersonPickDialog({
  open,
  title,
  excludeIds,
  takenIds,
  onClose,
  onPick
}: {
  open: boolean
  title: string
  /** 不进池（自己）。 */
  excludeIds: ReadonlySet<number>
  /** 置灰打勾禁选（已是下级）。 */
  takenIds: ReadonlySet<number>
  onClose(): void
  onPick(row: ContactRowDto): void
}): React.ReactElement {
  const { t } = useTranslation()
  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  const [prevOpen, setPrevOpen] = useState(open)
  if (prevOpen !== open) {
    setPrevOpen(open)
    if (!open) {
      setSearchInput('')
      setSearch('')
    }
  }
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(searchInput.trim()), SEARCH_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [searchInput])

  // 🔴 带 limit 请求：弹层本来就只渲染前 `PICK_CANDIDATE_CAP` 条，不传 limit 等于
  // 为了 200 条候选把整张通讯录（活库「全部」视图 ≈900KB）搬过来，每个防抖搜索词
  // 还在缓存里留一份。
  // 代价说清楚：截断从「过滤后取前 N」变成「取前 N 再过滤」，候选里的机器人 / 隐藏
  // 行会占掉名额。活库实测 density 前 200 全是 person 且未隐藏（占用 0 条），且候选
  // 不够时用户本来就该用搜索框 —— 拿一次全表来避免这个边角不划算。
  const listQuery = useContactList({
    view: 'all',
    q: search,
    sort: 'density',
    enabled: open,
    limit: PICK_CANDIDATE_CAP
  })
  // 池过滤照原型：person / 非隐藏；exclude 不渲染（本人）。
  // 🔴 task 08-14 WP-3 起不再排除 is_self —— owner「上下级也无法关联我」：
  // 「我」得能被选成别人的上级、也得能出现在候选里。
  const items = useMemo(
    () =>
      (listQuery.data?.items ?? [])
        .filter((row) => row.kind === 'person' && row.hidden_at == null && !excludeIds.has(row.id))
        .slice(0, PICK_CANDIDATE_CAP),
    [excludeIds, listQuery.data]
  )

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!next) onClose()
      }}
    >
      <DialogContent
        dismiss="free"
        className="max-h-[84vh] w-[520px] max-w-[calc(100vw-2rem)] grid-rows-[auto_1fr]"
      >
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        {/* 滚动形态照 MergeContactsDialog：外层整体滚，min-h 兜住空列表时的塌缩。
            🔴 四边都要 padding（不能只 `pr-1`）—— PersonPicker 的搜索框焦点态是
            `ring-2`，而 ring 是 box-shadow：净空 < 2px 的那几边会被 overflow 裁掉，
            视觉上变成「只有右下两边的不规则阴影」。三个消费者同一几何，同一处置。 */}
        <div className="min-h-[280px] overflow-y-auto p-1 scrollbar-thin">
          <PersonPicker
            items={items}
            loading={listQuery.isPending}
            search={searchInput}
            onSearchChange={setSearchInput}
            searchPlaceholder={t('contacts.search.placeholder')}
            mode="single"
            onPick={onPick}
            takenIds={takenIds}
            empty={
              listQuery.isError ? (
                <InlineLoadError
                  text={t('contacts.empty.loadFailed')}
                  onReload={() => void listQuery.refetch()}
                />
              ) : (
                <p className="rounded-[var(--r-card)] border border-ink-border bg-ink-2/50 px-3 py-2.5 text-meta text-ink-fg-3">
                  {t('contacts.picker.empty')}
                </p>
              )
            }
          />
        </div>
      </DialogContent>
    </Dialog>
  )
}

export function ContactOrgSection({ detail }: { detail: ContactDetailDto }): React.ReactElement {
  const { t } = useTranslation()
  const api = useContactsApi()
  const invalidate = useInvalidateContact()
  // 记下从谁跳过去的，对方档案头上才能「返回」。
  const openRelated = useContactNavigation((state) => state.openRelated)
  const openContact = (id: number): void => openRelated(detail.id, id)
  const [pickFor, setPickFor] = useState<'manager' | 'report' | null>(null)

  const manager = detail.manager
  const reports = detail.reports
  const peers = detail.peers
  // 弹层的 exclude / taken（裁决 10：指定上级 taken=自己；添加下级 taken=自己+已是
  // 其下级者。自己照原型 exclude 不进池，其余走 taken 置灰打勾）。
  const pickExcludeIds = useMemo(() => new Set([detail.id]), [detail.id])
  const pickTakenIds = useMemo(
    () => (pickFor === 'report' ? new Set(reports.map((r) => r.id)) : new Set<number>()),
    [pickFor, reports]
  )
  const subjectPrimaryEmail =
    detail.emails.find((email) => email.is_primary)?.address ?? detail.emails[0]?.address ?? null

  // 写面统一走「改 contactId 的 manager 字段」（🔒 只存一侧）。先改正在看的档案：改的是
  // 这个人自己的上级就换上级卡，改的是别人就增删下级列表；失败自动退回。成功后失效本人、
  // 新旧上级的 detail + 列表（汇报线分组 / 行菜单可用性都吃 list 的 manager 字段）。
  const setManager = useOptimisticMutation({
    mutationFn: (input: {
      /** 被改上级的那个人。 */
      subject: ContactRelPersonDto
      manager: ContactRelPersonDto | null
      /** 正在看的档案。 */
      viewerId: number
    }) => api.setManager(input.subject.id, input.manager?.id ?? null),
    optimistic: ({ subject, manager: next, viewerId }) => [
      patchCache<ContactDetailDto>(
        qk.contacts.detail(viewerId),
        (current) =>
          subject.id === viewerId
            ? { ...current, manager: next, manager_src: next === null ? null : 'manual' }
            : {
                ...current,
                reports: [
                  ...current.reports.filter((report) => report.id !== subject.id),
                  ...(next?.id === viewerId ? [subject] : [])
                ]
              },
        { exact: true }
      )
    ],
    errorTitle: t('contacts.toast.saveFailed'),
    onSuccess: ({ previous_manager: previous }, { subject, manager: next }) => {
      const contactId = subject.id
      const name = personName(subject)
      const touched = new Set(
        [contactId, previous?.id, next?.id].filter((id): id is number => id !== undefined)
      )
      const refresh = (): void => {
        for (const id of touched) void invalidate(id)
      }
      refresh()
      // 本来就是这样，什么都没改。
      if ((previous?.id ?? null) === (next?.id ?? null)) return
      const title =
        next === null
          ? t('contacts.toast.managerRemoved', { name, manager: personName(previous!) })
          : previous
            ? t('contacts.toast.managerReplaced', {
                name,
                prev: personName(previous),
                next: personName(next)
              })
            : t('contacts.toast.managerSet', { name, manager: personName(next) })
      offerUndo({
        title,
        undo: () =>
          previous
            ? api.setManager(contactId, previous.id, previous.src ?? undefined)
            : api.setManager(contactId, null),
        onUndone: refresh
      })
    }
  })
  const self = relPersonOf(detail, subjectPrimaryEmail)

  const composeCc = (): void => {
    if (!manager) return
    openNewCompose(
      subjectPrimaryEmail ?? undefined,
      manager.primary_email ? [manager.primary_email] : undefined
    )
    if (subjectPrimaryEmail) {
      toastSuccess(t('contacts.toast.composePrefill', { email: subjectPrimaryEmail }))
    }
  }

  return (
    <section>
      <SecHead
        title={t('contacts.org.section')}
        right={
          manager ? (
            <GhostBtn icon={Send} label={t('contacts.org.composeCc')} onClick={composeCc} />
          ) : undefined
        }
      />
      <div className="flex flex-col gap-2.5">
        {/* ── 上级 ── */}
        <div>
          <div className="mb-[5px] flex items-center gap-[7px]">
            <span className="text-micro text-ink-fg-2">{t('contacts.org.manager')}</span>
            {manager && detail.manager_src === 'auto' ? <AutoSrcMark /> : null}
            <span className="flex-1" />
            <GhostBtn
              icon={manager ? Pencil : Plus}
              label={t('contacts.org.setManager')}
              onClick={() => setPickFor('manager')}
            />
          </div>
          {manager ? (
            <RelChip
              person={manager}
              big
              onOpen={() => openContact(manager.id)}
              onRemove={() =>
                setManager.mutate({ subject: self, manager: null, viewerId: detail.id })
              }
              removeLabel={t('contacts.org.unlink')}
            />
          ) : (
            <DashedNote>{t('contacts.org.noManager')}</DashedNote>
          )}
        </div>

        {/* ── 下级（反查） ── */}
        <div>
          <div className="mb-[5px] flex items-center gap-[7px]">
            <span className="text-micro text-ink-fg-2">{t('contacts.org.reports')}</span>
            <span className="font-mono text-micro tabular-nums text-ink-fg-3">
              {reports.length}
            </span>
            <span className="flex-1" />
            <GhostBtn
              icon={Plus}
              label={t('contacts.org.addReport')}
              onClick={() => setPickFor('report')}
            />
          </div>
          {reports.length > 0 ? (
            <div className="flex flex-col gap-[5px]">
              {reports.map((report) => (
                <RelChip
                  key={report.id}
                  person={report}
                  onOpen={() => openContact(report.id)}
                  onRemove={() =>
                    setManager.mutate({ subject: report, manager: null, viewerId: detail.id })
                  }
                  removeLabel={t('contacts.org.unlink')}
                />
              ))}
            </div>
          ) : (
            <DashedNote>{t('contacts.org.noReports')}</DashedNote>
          )}
        </div>

        {/* ── 同组织同事（派生，peers 空整块不渲染） ── */}
        {peers.length > 0 ? (
          <div>
            <div className="mb-[5px] text-micro text-ink-fg-2">{t('contacts.org.peers')}</div>
            <div className="flex flex-wrap gap-1.5">
              {peers.map((peer) => (
                <button
                  key={peer.id}
                  type="button"
                  onClick={() => openContact(peer.id)}
                  className="inline-flex items-center gap-1.5 rounded-full border border-ink-border bg-ink-fg/[0.03] py-[3px] pl-1 pr-[9px] transition-colors duration-fast ease-standard hover:border-coral/35"
                >
                  <Monogram
                    displayName={peer.display_name}
                    primaryEmail={peer.primary_email}
                    kind={peer.kind}
                    size={18}
                  />
                  <span className="text-meta text-ink-fg-1">
                    {peer.display_name ?? peer.primary_email?.split('@')[0] ?? '—'}
                  </span>
                </button>
              ))}
            </div>
          </div>
        ) : null}
      </div>

      <PersonPickDialog
        open={pickFor !== null}
        title={t(pickFor === 'report' ? 'contacts.org.addReport' : 'contacts.org.setManager')}
        excludeIds={pickExcludeIds}
        takenIds={pickTakenIds}
        onClose={() => setPickFor(null)}
        onPick={(row) => {
          const picked = relPersonOf(row, row.primary_email)
          if (pickFor === 'manager') {
            setManager.mutate({ subject: self, manager: picked, viewerId: detail.id })
          } else if (pickFor === 'report') {
            // 「添加下级」= 写对方的 manager 字段（无双写）。
            setManager.mutate({ subject: picked, manager: self, viewerId: detail.id })
          }
          setPickFor(null)
        }}
      />
    </section>
  )
}
