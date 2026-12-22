// 档案页的 AI 画像：有画像时是一段话加几行要点、人物轨迹和待采纳的建议值，没有时说明原因。
// 画像文字来自模型，一律按纯文本显示，不解析 markdown 和 HTML。

import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useTranslation } from 'react-i18next'
import type {
  ContactProfileDocument,
  ContactProfileDto,
  ContactProfileSuggestionField
} from '@shared/api/types/contact'
import { useAgentsNavigation } from '@shared/components/agents/navigation'
import { CONTACT_PROFILE_AGENT_ID } from '@shared/components/agents/shared'
import { Loader2, RefreshCwIcon, SparklesIcon } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { StatusText } from '@shared/components/ui/StatusText'
import { SuggestRow } from '@shared/components/ui/suggest-row'
import { Surface } from '@shared/components/ui/Surface'
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger
} from '@shared/components/ui/tooltip'
import { useNowTick } from '@shared/hooks/useNowTick'
import { formatMatterAgo } from '@shared/lib/matterDerive'
import { toastFailure } from '@shared/lib/toastFailure'
import { useActiveEmail } from '@shared/state/active-email'
import { toastSuccess } from '@shared/state/toast'
import { Quote } from 'lucide-react'

import { LabeledRow, OutOfFrameBadge, SecHead } from './parts'
import { parseEvidenceRefs, stripEvidenceRefs } from './evidenceRefs'
import {
  useAdoptProfileSuggestion,
  useEvidenceEmailMeta,
  useIgnoreProfileSuggestion,
  useRefreshContactProfile
} from './hooks'

/** 证据角标 —— 画像里**唯一**的引证长相，正文内联引用与轨迹的 `ev` 共用这一个。
 *
 *  引证是个角标，不是正文的一部分：早先两处都渲染成「⟨引号图标⟩证据 12345」的斜体钮
 *  （轨迹那处还独占一行），一屏下来满是「证据 xxxxx」（dogfood 原话）。现在只留一个 9px
 *  引号图标 —— 灰且半透明，hover 才回到全不透明；点击跳邮件一字未动。
 *
 *  🔴 **不用原生 `title`**：0819 dogfood owner 报「hover 没显示」。根因不是没写，是 Electron
 *  下原生 tooltip 延迟长得没法用（`ui/HoverTip.tsx` 的文件头早就记了这条），而且它只能显示
 *  一行「证据 N」，owner 要的是「不点进去就知道引的是哪封」。改用仓库的 Radix Tooltip
 *  （`ui/tooltip.tsx` 里那条「更实质内容走 Radix」的分工），内容 = 证据 id + 邮件主题。
 *  🔴 主题**hover 才查**（`open` 直接当 query 的 enabled）：一张卡十几个角标，渲染时预取
 *  等于白拉十几次。主题先不在也照样出 tooltip（先显示 id），到了再补一行。 */
function EvidenceBadge({
  internalId,
  onEvidence
}: {
  internalId: number
  onEvidence(internalId: number): void
}): React.ReactElement {
  const { t, i18n } = useTranslation()
  const [open, setOpen] = useState(false)
  // 读屏照旧能区分是第几条证据；看得见的提示只说引的是哪封邮件，内部 id 只用于跳转。
  const label = t('contacts.profile.evidence', { ref: internalId })
  const meta = useEvidenceEmailMeta(internalId, open)
  const subject = meta.data?.subject?.trim()
  const received = meta.data?.date_received ? new Date(meta.data.date_received) : null
  const date =
    received && !Number.isNaN(received.getTime())
      ? received.toLocaleDateString(i18n.language, {
          year: 'numeric',
          month: 'numeric',
          day: 'numeric'
        })
      : null
  return (
    <Tooltip open={open} onOpenChange={setOpen}>
      <TooltipTrigger asChild>
        <button
          type="button"
          onClick={() => onEvidence(internalId)}
          aria-label={label}
          className="mx-px inline-flex align-baseline text-ink-fg-3 opacity-50 transition-opacity duration-fast ease-standard hover:opacity-100"
        >
          <Quote size={9} aria-hidden />
        </button>
      </TooltipTrigger>
      {/* `pointer-events-none` 跟随 HoverTip 的既定做法：这块是纯信息，不该在浮着的时候
          把底下那行正文的点击 / hover 挡住（Radix 的 TooltipContent 默认是能接指针的）。 */}
      <TooltipContent side="top" className="pointer-events-none max-w-[280px]">
        {/* 三态：查到主题 / 查不到（删了）/ 还在路上。还在路上只写「来源邮件」，不先塞一行
            「加载中」再抖一下。 */}
        {subject ? (
          <div className="truncate text-aux text-ink-fg">
            {date
              ? t('contacts.profile.evidenceSource', { subject, date })
              : t('contacts.profile.evidenceSourceNoDate', { subject })}
          </div>
        ) : meta.isSuccess || meta.isError ? (
          <div className="text-aux text-ink-fg-3">{t('contacts.profile.evidenceMissing')}</div>
        ) : (
          <div className="text-aux text-ink-fg-3">{t('contacts.profile.evidencePending')}</div>
        )}
      </TooltipContent>
    </Tooltip>
  )
}

/** 纯文本 + 内联证据角标。 */
function InlineRefs({
  text,
  onEvidence
}: {
  text: string
  onEvidence(internalId: number): void
}): React.ReactElement {
  const segments = parseEvidenceRefs(text)
  // 没有引用（绝大多数段落）→ 原样一个文本节点，DOM 与改造前完全一致。
  if (!segments.some((segment) => segment.kind === 'ref')) return <>{text}</>
  return (
    <>
      {segments.map((segment, index) =>
        segment.kind === 'text' ? (
          segment.value
        ) : (
          <EvidenceBadge key={index} internalId={segment.value} onEvidence={onEvidence} />
        )
      )}
    </>
  )
}

/** 建议字段 → 身份信息区共用的标签键（同一个字段在两处必须叫同一个名字）。 */
const SUGGESTION_LABEL_KEY: Record<ContactProfileSuggestionField, string> = {
  formal_name: 'contacts.field.formalName',
  department: 'contacts.field.dept',
  phone: 'contacts.field.phone'
}

/** 没有画像时的说明：一句话说明状态，一句补充，右侧最多一个操作。 */
function ProfileNotice({
  title,
  status,
  hint,
  action
}: {
  title: string
  status?: React.ReactNode
  hint: string
  action: React.ReactNode
}): React.ReactElement {
  return (
    <Surface className="-mx-3 flex flex-wrap items-center gap-x-4 gap-y-2 px-3 py-3">
      <div className="min-w-[16rem] flex-1">
        <div className="flex flex-wrap items-center gap-2">
          <SparklesIcon size={16} active={false} aria-hidden className="shrink-0 text-ink-fg-2" />
          <h3 className="text-aux font-semibold text-ink-fg">{title}</h3>
          {status}
        </div>
        <p className="mt-1 text-aux text-ink-fg-2 [text-wrap:pretty]">{hint}</p>
      </div>
      {action}
    </Surface>
  )
}

function Generating(): React.ReactElement {
  const { t } = useTranslation()
  return (
    <StatusText icon={<Loader2 className="animate-spin" />}>
      {t('contacts.profile.refreshing')}
    </StatusText>
  )
}

/** 标题右边的一行：基于多少封、什么时候更新的、之后又多了多少封，加刷新按钮。 */
function Provenance({
  document,
  profile,
  mailCount,
  busy,
  now,
  locale,
  onRefresh
}: {
  document: ContactProfileDocument
  profile: ContactProfileDto
  mailCount: number
  busy: boolean
  now: number
  locale: string
  onRefresh(): void
}): React.ReactElement {
  const { t } = useTranslation()
  const window = document.evidence_window
  const ago =
    profile.profile_updated_at != null
      ? formatMatterAgo(profile.profile_updated_at, now, locale)
      : '—'
  // 证据窗的 `from`/`to` 是邮件内部编号，对用户没有意义，只说邮件数。
  // 增量轮的 `mail_count` 只是这一轮新读的封数，画像还建立在之前各轮之上，不能说「基于 n 封」。
  const basis = t(
    window?.mode === 'incremental'
      ? 'contacts.profile.provenanceIncremental'
      : 'contacts.profile.provenance',
    { n: window?.mail_count ?? profile.profile_mail_count ?? 0, ago }
  )
  const newer =
    profile.profile_mail_count != null ? Math.max(0, mailCount - profile.profile_mail_count) : 0
  return (
    <div className="flex min-w-0 items-center gap-2 text-aux text-ink-fg-2">
      {profile.status === 'failed' ? (
        <StatusText tone="fail">{t('contacts.profile.failed')}</StatusText>
      ) : null}
      {busy ? (
        <Generating />
      ) : (
        <span className="min-w-0 truncate tabular-nums">
          {basis}
          {newer > 0 ? ` · ${t('contacts.profile.newer', { n: newer })}` : null}
        </span>
      )}
      <HoverTip asChild text={t('contacts.profile.refresh')}>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={busy}
          onClick={onRefresh}
          aria-label={t('contacts.profile.refresh')}
          className="w-7 shrink-0 px-0 text-ink-fg-2"
        >
          <RefreshCwIcon />
        </Button>
      </HoverTip>
    </div>
  )
}

export interface ContactProfileCardProps {
  contactId: number
  profile: ContactProfileDto
  /** 阈值文案里的「当前 N 封」= 该联系人的往来总数。 */
  mailCount: number
}

export function ContactProfileCard({
  contactId,
  profile,
  mailCount
}: ContactProfileCardProps): React.ReactElement {
  const { t, i18n } = useTranslation()
  const locale = i18n.language || 'zh-CN'
  const navigate = useNavigate()
  const openAgentConfig = useAgentsNavigation((state) => state.openConfig)
  const setActiveEmail = useActiveEmail((state) => state.setActive)
  const now = useNowTick()
  // 「全部采纳」串行执行期间的整区禁用（后端无批量端点，见下）。
  const [adoptingAll, setAdoptingAll] = useState(false)

  const refresh = useRefreshContactProfile(contactId)
  const adopt = useAdoptProfileSuggestion(contactId, t('contacts.toast.saveFailed'))
  const ignore = useIgnoreProfileSuggestion(contactId, {
    errorTitle: t('contacts.toast.saveFailed'),
    ignoredTitle: (field) => t('contacts.toast.ignored', { field: t(SUGGESTION_LABEL_KEY[field]) })
  })

  const document = profile.document
  // busy = 后端已在跑 OR 本地请求在途（202 返回到下一次轮询之间的空窗也要显示生成中）。
  const generating = profile.status === 'running' || refresh.isPending
  const suggestBusy = adopt.isPending || ignore.isPending || adoptingAll
  // 采纳、忽略都是乐观的（这一行先消失，失败才回来），在途时只锁正在处理的那一行。
  const rowBusy = (field: ContactProfileSuggestionField): boolean =>
    adoptingAll ||
    (adopt.isPending && adopt.variables?.field === field) ||
    (ignore.isPending && ignore.variables === field)

  const runRefresh = (): void => {
    if (generating) return
    refresh.mutate(undefined, {
      onSuccess: () => toastSuccess(t('contacts.toast.profileRunning')),
      onError: (error) => {
        toastFailure({ title: t('contacts.toast.profileFailed'), error, t })
      }
    })
  }

  // 🔴 `{ navTarget: true }` 不是可选装饰：证据邮件常常不在收件箱列表当前加载窗口里
  //（也可能被 view / Focused tab / 二值筛选挡在 orderedIds 之外）。少了它，
  // useEmailListRows 的 active-reset 会在下一个微任务里把 active 抢回列表第一封 ——
  // 正文闪一下目标邮件就跳走，表现正是 dogfood 报的「点击也无法跳转」。
  // EmailDetail 本身按 id 独立取详情，豁免之后窗口外的邮件照样打得开。
  // 先例：`agents/EmailSourcePanel.tsx` 的 openInbox（同样只有 internal_id、没有 mailbox）。
  const openEvidence = (internalId: number): void => {
    setActiveEmail(internalId, { navTarget: true })
    void navigate({ to: '/' })
  }

  // 🔴 剥在写路径的入口，不是在调用点：老数据的建议值带 `[id: 54216]` 尾巴，写进身份字段
  // 就把脏标记落库了（后端同批也在修采纳侧，两边幂等不冲突）。toast 同样报剥后值，
  // 免得界面显示干净、回执却是脏的。
  const adoptOne = (field: ContactProfileSuggestionField, rawValue: string): void => {
    const value = stripEvidenceRefs(rawValue)
    adopt.mutate(
      { field, value },
      {
        onSuccess: () =>
          toastSuccess(
            t('contacts.toast.adopted', { field: t(SUGGESTION_LABEL_KEY[field]), value })
          )
      }
    )
  }

  // 成功后的「已忽略 · 撤销」提示和失败提示都在 useIgnoreProfileSuggestion 里。
  const ignoreOne = (field: ContactProfileSuggestionField): void => ignore.mutate(field)

  // 「全部采纳」：后端没有批量端点 → 串行 for-await。串行（而非 Promise.all）是必需的：
  // 每条 adopt 都读改写同一行的 `identity_locks_json`，并发会互相覆盖掉锁。
  // 任一失败即停并报错（失败的那一条回到卡上），已成功的那几条保留。
  const adoptAll = async (): Promise<void> => {
    if (suggestBusy) return
    const pending = profile.suggestions
    setAdoptingAll(true)
    let done = 0
    try {
      for (const item of pending) {
        // 与 adoptOne 同一道剥离（这条路径不经过它）。
        await adopt.mutateAsync({ field: item.field, value: stripEvidenceRefs(item.value) })
        done += 1
      }
      toastSuccess(t('contacts.toast.adoptedAll', { n: done }))
    } catch {
      // 失败提示由 useAdoptProfileSuggestion 统一弹，这里只停下。
    } finally {
      setAdoptingAll(false)
    }
  }

  // ── 四种「没有画像」：未开启 / 证据不足 / 未达阈值 / 已达阈值等下一轮 ─────────────
  const generate = (label: string): React.ReactElement => (
    <Button
      type="button"
      variant="secondary"
      size="sm"
      disabled={profile.status === 'running'}
      pending={refresh.isPending}
      onClick={runRefresh}
    >
      {label}
    </Button>
  )
  if (!document) {
    if (profile.status === 'unconfigured') {
      return (
        <ProfileNotice
          title={t('contacts.profile.off')}
          hint={t('contacts.profile.offHint')}
          action={
            <Button
              type="button"
              variant="secondary"
              size="sm"
              onClick={() => {
                openAgentConfig(CONTACT_PROFILE_AGENT_ID)
                void navigate({ to: '/agents' })
              }}
            >
              {t('contacts.profile.offCta')}
            </Button>
          }
        />
      )
    }
    if (profile.status === 'skipped') {
      return (
        <ProfileNotice
          title={t('contacts.profile.insufficient')}
          hint={t('contacts.profile.insufficientHint', {
            n: profile.attempted_mail_count ?? mailCount
          })}
          action={generate(t('contacts.profile.retry'))}
        />
      )
    }
    const queued = profile.status === 'pending_batch' || profile.eligible
    return (
      <ProfileNotice
        title={t(queued ? 'contacts.profile.queued' : 'contacts.profile.threshold')}
        status={
          generating ? (
            <Generating />
          ) : profile.status === 'failed' ? (
            <StatusText tone="fail">{t('contacts.profile.failed')}</StatusText>
          ) : null
        }
        hint={
          queued
            ? t('contacts.profile.queuedHint', { n: mailCount, min: profile.profile_min })
            : t('contacts.profile.thresholdHint', {
                min: profile.profile_min,
                n: mailCount,
                need: profile.needed_mail_count
              })
        }
        action={generate(t('contacts.profile.thresholdCta'))}
      />
    )
  }

  const suggestions = profile.suggestions
  const plainList = (items: string[]): string => items.map(stripEvidenceRefs).join(' · ')
  return (
    <TooltipProvider delayDuration={200}>
      <Surface className="-mx-3 px-3 py-2.5">
        <SecHead
          className="flex-wrap gap-y-0"
          icon={
            <SparklesIcon size={16} active={false} aria-hidden className="shrink-0 text-ink-fg-2" />
          }
          title={t('contacts.profile.title')}
          right={
            <Provenance
              document={document}
              profile={profile}
              mailCount={mailCount}
              busy={generating}
              now={now}
              locale={locale}
              onRefresh={runRefresh}
            />
          }
        />

        {/* 画像文字一律按纯文本显示，只有 `[id:N]` 引用换成角标。 */}
        <p className="mb-2 whitespace-pre-wrap text-body text-ink-fg [text-wrap:pretty]">
          <InlineRefs text={document.summary} onEvidence={openEvidence} />
        </p>

        {document.topics.length > 0 ? (
          <LabeledRow label={t('contacts.profile.topics')}>{plainList(document.topics)}</LabeledRow>
        ) : null}
        {document.projects.length > 0 ? (
          <LabeledRow label={t('contacts.profile.projects')}>
            {plainList(document.projects)}
          </LabeledRow>
        ) : null}
        {document.communication_style ? (
          <LabeledRow label={t('contacts.profile.style')}>
            <InlineRefs text={document.communication_style} onEvidence={openEvidence} />
          </LabeledRow>
        ) : null}
        {document.contradictions.length > 0 ? (
          <LabeledRow label={t('contacts.profile.contradiction')}>
            {document.contradictions.map((text, index) => (
              <div key={`${index}-${text}`}>
                <InlineRefs text={text} onEvidence={openEvidence} />
              </div>
            ))}
          </LabeledRow>
        ) : null}

        {document.evolution.length > 0 ? (
          <div className="-mx-3 mt-2 border-t border-[var(--hairline)] px-3 pt-2">
            <SecHead title={t('contacts.profile.evolution')} />
            {document.evolution.map((item, index) => (
              <LabeledRow
                key={`${item.at}-${index}`}
                label={<span className="tabular-nums">{item.at}</span>}
              >
                <InlineRefs text={item.text} onEvidence={openEvidence} />
                {item.ev != null ? (
                  <EvidenceBadge internalId={item.ev} onEvidence={openEvidence} />
                ) : null}
              </LabeledRow>
            ))}
          </div>
        ) : null}

        {suggestions.length > 0 ? (
          <div className="-mx-3 mt-2 border-t border-[var(--hairline)] px-3 pt-2">
            <SecHead
              title={t('contacts.profile.suggest')}
              count={suggestions.length}
              right={
                suggestions.length > 1 ? (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={suggestBusy}
                    onClick={() => void adoptAll()}
                    className="-mr-2.5"
                  >
                    {t('contacts.profile.adoptAll')}
                  </Button>
                ) : undefined
              }
            />
            {suggestions.map((item) => (
              <SuggestRow
                key={item.field}
                label={t(SUGGESTION_LABEL_KEY[item.field])}
                badge={<OutOfFrameBadge value={item.out_of_frame} />}
                // 老数据里的建议值带 `[id: 54216]` 尾巴。
                value={stripEvidenceRefs(item.value)}
                adoptLabel={t('contacts.profile.adopt')}
                ignoreLabel={t('contacts.profile.ignore')}
                busy={rowBusy(item.field)}
                onAdopt={() => adoptOne(item.field, item.value)}
                onIgnore={() => ignoreOne(item.field)}
              />
            ))}
            <p className="mt-1 text-aux text-ink-fg-2 [text-wrap:pretty]">
              {t('contacts.profile.suggestHint')}
            </p>
          </div>
        ) : null}
      </Surface>
    </TooltipProvider>
  )
}
