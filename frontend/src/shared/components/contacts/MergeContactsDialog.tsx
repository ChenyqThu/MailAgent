// 合并 dialog（task 08-13 WP3，设计 §2.4 / D6：两步 560→760px）。
//
// 步骤 1（560px）：搜索另一条记录（PersonPicker 单选；排除自己，已合并的记录服务端
// 已滤）。入口 ②（治理台的合并建议）跳过此步直入步骤 2；合并成功后才把那条建议标为
// 已采纳，撤销合并时放回待审队列。
// 步骤 2（760px）：左右两列对照 + 每列底部「保留这一条」单选 + 「合并后」结果卡
// （主邮箱单选 + 每行曾用勾选 + N 封·最近区间、变体并集、事项并集、被并方去向）
// + 连带冲突黄色提示（两侧事项交集，逐个 matter，不静默）+ 克制红色危险提示。
//
// 🔴 默认值全部来自 `mergeModel.ts` 纯函数（last_seen 推导 + 60 天条款，与保留方
// 无关）；失败分支 = toast「合并未完成 · 两条记录都未改动」，dialog 停在步骤 2、
// 无乐观更新。成功 = 带「撤销」的 toast → 关闭 → onMerged(winnerId)（列表/详情切保留方）。

import { useEffect, useMemo, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'

import type {
  ContactDetailDto,
  ContactEmailDto,
  ContactMergeResult
} from '@shared/api/types/contact'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'
import { CircleAlert, TriangleAlert } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { Checkbox } from '@shared/components/ui/checkbox'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@shared/components/ui/dialog'
import { RadioGroup, RadioGroupItem } from '@shared/components/ui/radio-group'
import { Surface } from '@shared/components/ui/Surface'
import { cn } from '@shared/lib/cn'
import { offerUndo } from '@shared/lib/deferredCommit'
import { asWriteError } from '@shared/lib/ipcErrors'
import { qk } from '@shared/lib/queryKeys'
import { formatList } from '@shared/lib/formatList'
import { toastFailure } from '@shared/lib/toastFailure'

import { Bar } from './ContactSkeleton'
import { Monogram } from './Monogram'
import { ContactPip, InlineLoadError, LabeledRow, SecHead } from './parts'
import { PersonPicker } from './PersonPicker'
import { useContactDetail, useContactList, useContactMatters, useContactsApi } from './hooks'
import {
  defaultKeepContactId,
  defaultMergeFormer,
  defaultMergePrimary,
  mergeMatterConflicts,
  mergeMatterUnion,
  mergeVariantUnion,
  type MergeMatterRef
} from './mergeModel'

const SEARCH_DEBOUNCE_MS = 250
/** 步骤 1 候选展示上限：dialog 列表无虚拟滚动；按往来密度排序 + 服务端 q 收窄，
 *  截断的都是长尾（同 matters picker 的 PICKER_POOL_CAP 语义）。 */
const MERGE_CANDIDATE_CAP = 200

/** 撤销合并被拒（409）时，后端 `data.reasons` 里的原因；其余值界面不认识，不展示。 */
const UNDO_BLOCK_REASONS = [
  'loser_not_merged',
  'winner_merged',
  'emails_changed',
  'stakeholders_changed',
  'managers_changed',
  'self_changed'
] as const

function undoBlockReasons(error: unknown): string[] {
  if (asWriteError(error).code !== 'E_CONFLICT') return []
  const reasons = (error as { data?: { reasons?: unknown } }).data?.reasons
  return Array.isArray(reasons)
    ? UNDO_BLOCK_REASONS.filter((reason) => reasons.includes(reason))
    : []
}

export interface MergeContactsDialogProps {
  open: boolean
  onOpenChange(open: boolean): void
  /** 入口 ①：详情页「合并到另一条记录…」—— A 侧固定，步骤 1 搜另一条。 */
  sourceId: number | null
  /** 入口 ②：列表多选恰 2 条 —— 直入步骤 2。 */
  pairIds: readonly [number, number] | null
  /** 从治理台的合并建议进来时那条建议的 id：合并完成才标为已采纳，撤销合并时放回队列。 */
  suggestionId?: number | null
  onMerged(winnerId: number): void
}

function fmtMonth(ms: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short' }).format(ms)
}

function contactLabel(detail: ContactDetailDto): string {
  return (
    detail.display_name ??
    detail.emails.find((email) => email.is_primary)?.address ??
    detail.emails[0]?.address ??
    `#${detail.id}`
  )
}

function toMatterRefs(
  items: readonly { matter_id: number; public_id: string; title: string; role: string | null }[]
): MergeMatterRef[] {
  return items.map((item) => ({
    matter_id: item.matter_id,
    public_id: item.public_id,
    title: item.title,
    role: item.role
  }))
}

export function MergeContactsDialog({
  open,
  onOpenChange,
  sourceId,
  pairIds,
  suggestionId = null,
  onMerged
}: MergeContactsDialogProps): React.ReactElement {
  const { t, i18n } = useTranslation()
  const locale = i18n.language || 'zh-CN'
  const api = useContactsApi()
  const queryClient = useQueryClient()

  const aId = sourceId ?? pairIds?.[0] ?? null

  const [step, setStep] = useState<'pick' | 'preview'>('pick')
  const [otherId, setOtherId] = useState<number | null>(null)
  const [searchInput, setSearchInput] = useState('')
  const [search, setSearch] = useState('')
  const [keepChoice, setKeepChoice] = useState<number | null>(null)
  const [primaryChoice, setPrimaryChoice] = useState<string | null>(null)
  const [formerOverrides, setFormerOverrides] = useState<Record<string, boolean>>({})

  // 打开 / 换目标时整体重置（identity-key 模式，照 MatterStakeholderPicker）。
  const identity = `${open ? 'open' : 'closed'}:${sourceId ?? ''}:${pairIds?.join('+') ?? ''}`
  const [identityFor, setIdentityFor] = useState(identity)
  if (identityFor !== identity) {
    setIdentityFor(identity)
    if (open) {
      setStep(pairIds ? 'preview' : 'pick')
      setOtherId(pairIds?.[1] ?? null)
      setSearchInput('')
      setSearch('')
      setKeepChoice(null)
      setPrimaryChoice(null)
      setFormerOverrides({})
    }
  }

  // 步骤 1 搜索：防抖后走服务端 q（任一锚点邮箱/姓名/变体/组织可搜；
  // 250ms 照 ContactsWorkspace 的模式）。
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(searchInput.trim()), SEARCH_DEBOUNCE_MS)
    return () => window.clearTimeout(timer)
  }, [searchInput])

  // 带 limit 请求（同 ContactOrgSection 的选人弹层）：只渲染前 `MERGE_CANDIDATE_CAP`
  // 条，就别把整张通讯录搬过来。
  const listQuery = useContactList({
    view: 'all',
    q: search,
    sort: 'density',
    enabled: open && step === 'pick',
    limit: MERGE_CANDIDATE_CAP
  })
  const candidates = useMemo(
    () =>
      (listQuery.data?.items ?? []).filter((row) => row.id !== aId).slice(0, MERGE_CANDIDATE_CAP),
    [aId, listQuery.data]
  )

  const bId = otherId
  const previewEnabled = open && step === 'preview' && aId !== null && bId !== null
  // A 侧详情在步骤 1 就取 —— merge.sub 的 {name} 与预览都用它。
  // query-pending-ok: 没读到（a 为 null）且没报错时预览区显示骨架，见下方 MergePreviewSkeleton
  const detailA = useContactDetail(open ? aId : null, open && aId !== null)
  // query-pending-ok: 同上，b 为 null 且没报错时显示骨架
  const detailB = useContactDetail(previewEnabled ? bId : null, previewEnabled)
  const mattersA = useContactMatters(previewEnabled ? aId : null, previewEnabled)
  const mattersB = useContactMatters(previewEnabled ? bId : null, previewEnabled)

  const a = detailA.data ?? null
  const b = detailB.data ?? null
  const ready = a !== null && b !== null
  // 两边的事项都读到了，才知道合并后同一事项里会不会出现两个 TA。只有旧数据、重读失败也不算。
  const conflictsReady = mattersA.isSuccess && mattersB.isSuccess
  const conflictsFailed = mattersA.isError || mattersB.isError
  const detailError = (a === null && detailA.error) || (b === null && detailB.error) || null

  const keepId = ready
    ? (keepChoice ??
      defaultKeepContactId(
        { id: a.id, mail_count: a.mail_count, last_seen_at: a.last_seen_at },
        { id: b.id, mail_count: b.mail_count, last_seen_at: b.last_seen_at }
      ))
    : null
  const winner = ready ? (keepId === a.id ? a : b) : null
  const loser = ready ? (keepId === a.id ? b : a) : null

  const emails = useMemo<ContactEmailDto[]>(
    () => (ready ? [...a.emails, ...b.emails] : []),
    [a, b, ready]
  )
  const primary = primaryChoice ?? defaultMergePrimary(emails)
  const formerDefaults = useMemo(
    () => new Set(defaultMergeFormer(emails, primary)),
    [emails, primary]
  )
  const isFormerChecked = (address: string): boolean =>
    address !== primary && (formerOverrides[address] ?? formerDefaults.has(address))

  const matterRefsA = useMemo(() => toMatterRefs(mattersA.data?.items ?? []), [mattersA.data])
  const matterRefsB = useMemo(() => toMatterRefs(mattersB.data?.items ?? []), [mattersB.data])
  const conflicts = useMemo(
    () => mergeMatterConflicts(matterRefsA, matterRefsB),
    [matterRefsA, matterRefsB]
  )
  const conflictIds = useMemo(
    () => new Set(conflicts.map((matter) => matter.matter_id)),
    [conflicts]
  )
  const matterUnion = useMemo(
    () => mergeMatterUnion(matterRefsA, matterRefsB),
    [matterRefsA, matterRefsB]
  )
  const variantUnion = ready ? mergeVariantUnion(a.name_variants, b.name_variants) : []

  // 合并已经落地，只是取消勾选的曾用邮箱没改回在用：说清是这一步，重试只重做这一步。
  const reportRestoreFailed = (winnerId: number, addresses: string[], error: unknown): void => {
    toastFailure({
      title: t('contacts.merge.restoreFormerFailed', {
        emails: formatList(addresses, locale, 'unit')
      }),
      error,
      t,
      action: {
        label: t('common.retry'),
        onClick: () => {
          void (async () => {
            const still: string[] = []
            let lastError: unknown = null
            for (const address of addresses) {
              try {
                await api.setEmailFormer(winnerId, address, false)
              } catch (retryError) {
                still.push(address)
                lastError = retryError
              }
            }
            await queryClient.invalidateQueries({ queryKey: qk.contacts.all() })
            if (still.length > 0) reportRestoreFailed(winnerId, still, lastError)
          })()
        }
      }
    })
  }

  const merge = useMutation({
    mutationFn: async (): Promise<{
      detail: ContactMergeResult
      restoreFailed: string[]
      restoreError: unknown
      adoptedSuggestion: number | null
    }> => {
      if (!winner || !loser || !primary) throw new Error('merge preview not ready')
      const formerList = emails
        .map((email) => email.address)
        .filter((address) => isFormerChecked(address))
      const detail = await api.merge(winner.id, {
        loser_id: loser.id,
        primary_email: primary,
        former_emails: formerList
      })
      // 「落库按勾选写」的补角：本来就是曾用、但 owner 显式取消勾选的地址 ——
      // merge API 不清 former，这里补 unformer（幂等，走同一守卫）。失败不算
      // 合并失败（合并已落地，不能谎报「两条记录都未改动」），单独提示。
      const restoreFailed: string[] = []
      let restoreError: unknown = null
      for (const email of emails) {
        if (
          email.former_at != null &&
          email.address !== primary &&
          !isFormerChecked(email.address)
        ) {
          try {
            await api.setEmailFormer(winner.id, email.address, false)
          } catch (error) {
            restoreFailed.push(email.address)
            restoreError = error
          }
        }
      }
      // 合并的正是建议里那两位时，这条建议才算采纳（预览里点「换一条」就不是了）。采纳
      // 失败不影响合并，建议留在队列里，下次打开会发现两人已合并。
      const fromSuggestion =
        suggestionId !== null &&
        pairIds !== null &&
        pairIds.includes(winner.id) &&
        pairIds.includes(loser.id)
      const adoptedSuggestion = fromSuggestion
        ? await api.adoptSuggestion(suggestionId).then(
            () => suggestionId,
            () => null
          )
        : null
      return { detail, restoreFailed, restoreError, adoptedSuggestion }
    },
    onSuccess: async ({ detail, restoreFailed, restoreError, adoptedSuggestion }) => {
      // contacts 全域失效（列表 + 两侧 detail/mails/matters）+ 受影响事项。
      const refresh = (): Promise<unknown> =>
        Promise.all([
          queryClient.invalidateQueries({ queryKey: qk.contacts.all() }),
          queryClient.invalidateQueries({ queryKey: qk.matters.list() }),
          ...matterUnion.map((matter) =>
            queryClient.invalidateQueries({ queryKey: qk.matters.detail(matter.public_id) })
          )
        ])
      offerUndo({
        title: t('contacts.merge.done', { n: detail.emails.length }),
        undo: async () => {
          await api.undoMerge(detail.merge_id)
          // 合并拆回之后建议回到待审队列；放不回（例如 Agent 又提了同一条）不算撤销失败。
          if (adoptedSuggestion !== null) {
            await api.reopenSuggestion(adoptedSuggestion).catch(() => undefined)
          }
        },
        onUndone: () => void refresh(),
        onUndoError: (error) => {
          const reasons = undoBlockReasons(error)
          toastFailure({
            title: t('undo.failed'),
            error,
            t,
            detail:
              reasons.length === 0
                ? undefined
                : t('contacts.merge.undoBlocked', {
                    reasons: new Intl.ListFormat(locale, { type: 'conjunction' }).format(
                      reasons.map((reason) => t(`contacts.merge.undoBlock.${reason}`))
                    )
                  })
          })
        }
      })
      if (restoreFailed.length > 0) reportRestoreFailed(detail.id, restoreFailed, restoreError)
      await refresh()
      const winnerId = detail.id
      onOpenChange(false)
      onMerged(winnerId)
    },
    onError: (error) => toastFailure({ title: t('contacts.toast.mergeFailed'), error, t })
  })

  const sourceName = a?.display_name ?? ''

  // 换一条：清掉上一对的选择（保留方/主邮箱/曾用勾选都随对子失效）。
  const pickAnother = (): void => {
    setStep('pick')
    setOtherId(null)
    setKeepChoice(null)
    setPrimaryChoice(null)
    setFormerOverrides({})
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        overlayClassName="z-[70]"
        // 预览里改过保留方、主邮箱或曾用勾选，点外面不关，免得白选。
        dismiss={{
          dirty:
            merge.isPending ||
            keepChoice !== null ||
            primaryChoice !== null ||
            Object.keys(formerOverrides).length > 0
        }}
        className={cn(
          'z-[70] max-h-[84vh] max-w-[calc(100vw-2rem)] grid-rows-[auto_1fr_auto]',
          'transition-[width] duration-base ease-standard',
          step === 'pick' ? 'w-[560px]' : 'w-[760px]'
        )}
      >
        <DialogHeader>
          <DialogTitle>
            {t(step === 'pick' ? 'contacts.merge.title' : 'contacts.merge.previewTitle')}
          </DialogTitle>
          <DialogDescription>
            {step === 'pick'
              ? t('contacts.merge.sub', { name: sourceName })
              : t('contacts.merge.previewSub')}
          </DialogDescription>
        </DialogHeader>

        {/* p-1（非 pr-1）—— PersonPicker 搜索框的 focus-visible ring-2 是 2px box-shadow，
            此容器 overflow-y-auto 会裁掉紧贴边缘的 shadow；四边留 4px 呼吸空间防止 ring 被裁
            （同 MatterStakeholderPicker 的修法，dogfood 轮 5 反馈①波及的第二处挂载点）。 */}
        <div className="min-h-0 overflow-y-auto p-1 scrollbar-thin">
          {step === 'pick' ? (
            <PersonPicker
              items={candidates}
              loading={listQuery.isPending}
              search={searchInput}
              onSearchChange={setSearchInput}
              searchPlaceholder={t('contacts.merge.searchPlaceholder')}
              mode="single"
              onPick={(row) => {
                setOtherId(row.id)
                setKeepChoice(null)
                setPrimaryChoice(null)
                setFormerOverrides({})
                setStep('preview')
              }}
              empty={
                listQuery.isError ? (
                  <InlineLoadError
                    text={t('contacts.empty.loadFailed')}
                    onReload={() => void listQuery.refetch()}
                  />
                ) : (
                  <p className="px-3 py-2 text-aux text-ink-fg-2">{t('contacts.picker.empty')}</p>
                )
              }
            />
          ) : detailError !== null ? (
            <div className="flex flex-col items-center">
              <QueryErrorState
                title={t('contacts.detail.loadFailed')}
                error={detailError}
                onRetry={() => {
                  if (a === null) void detailA.refetch()
                  if (b === null) void detailB.refetch()
                }}
              />
              {a !== null ? (
                <Button variant="ghost" size="sm" onClick={pickAnother}>
                  {t('contacts.merge.pickAnother')}
                </Button>
              ) : null}
            </div>
          ) : !ready || !winner || !loser ? (
            <MergePreviewSkeleton />
          ) : (
            <div className="space-y-4">
              <RadioGroup
                value={String(keepId)}
                onValueChange={(value) => setKeepChoice(Number(value))}
                className="grid-cols-2 gap-3"
              >
                {[a, b].map((side) => (
                  <MergeSideCard
                    key={side.id}
                    detail={side}
                    matterCount={(side.id === a.id ? matterRefsA : matterRefsB).length}
                    locale={locale}
                  />
                ))}
              </RadioGroup>

              <section>
                <SecHead title={t('contacts.merge.result')} />
                <div className="mb-1 flex items-center gap-2.5">
                  <Monogram
                    displayName={winner.display_name}
                    primaryEmail={primary}
                    kind={winner.kind}
                    size={32}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-body font-semibold text-ink-fg">
                      {contactLabel(winner)}
                    </span>
                    <span className="block text-aux tabular-nums text-ink-fg-2">
                      {t('contacts.stat.exchange', {
                        n: a.mail_count + b.mail_count,
                        sent: a.sent_to_count + b.sent_to_count
                      })}
                    </span>
                  </span>
                </div>

                <div id="merge-primary-label" className="pt-1 text-aux text-ink-fg-2">
                  {t('contacts.merge.pickPrimary')}
                </div>
                <RadioGroup
                  aria-labelledby="merge-primary-label"
                  value={primary ?? ''}
                  onValueChange={setPrimaryChoice}
                  className="gap-0"
                >
                  {emails.map((email) => {
                    const isPrimary = email.address === primary
                    const range =
                      email.first_seen_at != null && email.last_seen_at != null
                        ? t('contacts.email.meta', {
                            n: email.mail_count,
                            from: fmtMonth(email.first_seen_at, locale),
                            to: fmtMonth(email.last_seen_at, locale)
                          })
                        : t('contacts.email.count', { n: email.mail_count })
                    return (
                      <div
                        key={email.address}
                        className="flex min-h-9 items-center gap-3 border-b border-[var(--hairline)] text-aux last:border-b-0"
                      >
                        <label className="flex min-h-9 min-w-0 flex-1 cursor-pointer items-center gap-2">
                          <RadioGroupItem value={email.address} className="shrink-0" />
                          <span
                            className={cn(
                              'truncate text-ink-fg',
                              !isPrimary &&
                                isFormerChecked(email.address) &&
                                'text-ink-fg-2 line-through'
                            )}
                          >
                            {email.address}
                          </span>
                          {isPrimary ? (
                            <ContactPip>{t('contacts.email.primary')}</ContactPip>
                          ) : null}
                        </label>
                        <span className="shrink-0 tabular-nums text-ink-fg-2">{range}</span>
                        {!isPrimary ? (
                          <label className="flex min-h-9 shrink-0 cursor-pointer items-center gap-1.5 text-ink-fg-1">
                            <Checkbox
                              checked={isFormerChecked(email.address)}
                              onCheckedChange={(value) =>
                                setFormerOverrides((current) => ({
                                  ...current,
                                  [email.address]: value === true
                                }))
                              }
                            />
                            {t('contacts.email.formerPip')}
                          </label>
                        ) : null}
                      </div>
                    )
                  })}
                </RadioGroup>

                {variantUnion.length > 0 ? (
                  <LabeledRow label={t('contacts.field.variants')} className="[&>span]:w-24">
                    {variantUnion.join(' · ')}
                  </LabeledRow>
                ) : null}

                {matterUnion.length > 0 ? (
                  <LabeledRow label={t('contacts.section.matters')} className="[&>span]:w-24">
                    {matterUnion.map((matter) => (
                      <div key={matter.matter_id}>
                        <div className="truncate">{matter.title}</div>
                        {conflictIds.has(matter.matter_id) ? (
                          <div className="flex items-start gap-1.5 pb-1 text-warn">
                            <TriangleAlert size={14} aria-hidden className="mt-0.5 shrink-0" />
                            <span>{t('contacts.merge.conflict', { matter: matter.title })}</span>
                          </div>
                        ) : null}
                      </div>
                    ))}
                  </LabeledRow>
                ) : null}

                <p className="pt-1 text-aux text-ink-fg-2">
                  {t('contacts.merge.loser', { name: contactLabel(loser) })}
                </p>
              </section>

              <div className="flex items-start gap-1.5 text-aux text-ink-fg-1">
                <CircleAlert size={14} aria-hidden className="mt-0.5 shrink-0 text-fail" />
                <p className="min-w-0">{t('contacts.merge.danger')}</p>
              </div>
            </div>
          )}
        </div>

        <DialogFooter className="items-center gap-2">
          {step === 'preview' ? (
            <Button type="button" variant="ghost" onClick={pickAnother} className="mr-auto">
              {t('contacts.merge.back')}
            </Button>
          ) : (
            <span className="mr-auto" />
          )}
          {step === 'preview' && ready && !conflictsReady ? (
            conflictsFailed ? (
              <InlineLoadError
                text={t('contacts.merge.conflictsFailed')}
                onReload={() => {
                  if (mattersA.isError) void mattersA.refetch()
                  if (mattersB.isError) void mattersB.refetch()
                }}
              />
            ) : (
              <span role="status" className="text-aux text-ink-fg-3">
                {t('contacts.merge.checkingConflicts')}
              </span>
            )
          ) : null}
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          {step === 'preview' ? (
            <Button
              disabled={!ready || !conflictsReady || primary === null}
              pending={merge.isPending}
              onClick={() => merge.mutate()}
            >
              <span className="block max-w-[260px] truncate">
                {winner
                  ? t('contacts.merge.confirm', { name: contactLabel(winner) })
                  : t('contacts.merge.title')}
              </span>
            </Button>
          ) : null}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function MergePreviewSkeleton(): React.ReactElement {
  return (
    <div aria-hidden className="grid grid-cols-2 gap-3" data-testid="merge-preview-skeleton">
      {['a', 'b'].map((side) => (
        <Surface key={side} className="flex flex-col gap-2.5">
          <Bar w="60%" h={13} />
          <Bar w="82%" />
          <Bar w="46%" />
          <Bar w="70%" />
        </Surface>
      ))}
    </div>
  )
}

/** 对照的一侧：这条记录现在的样子，底部选「保留这一条」。 */
function MergeSideCard({
  detail,
  matterCount,
  locale
}: {
  detail: ContactDetailDto
  matterCount: number
  locale: string
}): React.ReactElement {
  const { t } = useTranslation()
  const subtitle = [detail.organization, detail.department, detail.role_title]
    .filter(Boolean)
    .join(' · ')
  return (
    <Surface className="flex flex-col gap-1 text-aux text-ink-fg-2">
      <div className="mb-1 flex items-center gap-2.5">
        <Monogram
          displayName={detail.display_name}
          primaryEmail={
            detail.emails.find((email) => email.is_primary)?.address ??
            detail.emails[0]?.address ??
            null
          }
          kind={detail.kind}
          size={32}
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-body font-medium text-ink-fg">
            {contactLabel(detail)}
          </span>
          {subtitle ? <span className="block truncate">{subtitle}</span> : null}
        </span>
      </div>
      <div className="tabular-nums">
        {t('contacts.stat.exchange', { n: detail.mail_count, sent: detail.sent_to_count })}
      </div>
      {detail.first_seen_at != null && detail.last_seen_at != null ? (
        <div className="tabular-nums">
          {fmtMonth(detail.first_seen_at, locale)}–{fmtMonth(detail.last_seen_at, locale)}
        </div>
      ) : null}
      <div className="tabular-nums">
        {t('contacts.section.matters')} · {matterCount}
      </div>
      {detail.emails.map((email) => (
        <div key={email.address} className="truncate">
          {email.address}
        </div>
      ))}
      <label className="mt-auto flex min-h-8 cursor-pointer items-center gap-2 pt-1 text-ink-fg">
        <RadioGroupItem value={String(detail.id)} className="shrink-0" />
        {t('contacts.merge.keepThis')}
      </label>
    </Surface>
  )
}
