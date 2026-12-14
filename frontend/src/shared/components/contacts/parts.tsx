// 通讯录行/档案头的身份信号小件（设计 §3 组件清单：TwoWayBar / KindPip /
// SelfPip / HiddenPip / LockPill / SecHead）。全部 v3 token，圆角只用四档。
//
// 🔴 图标纪律（对齐批 2026-08-13）：原型 `cui.jsx` 给 KindPip/SelfPip 传的
// `bot` / `megaphone` / `usercheck` 在 `helpers.jsx::ICON_PATHS` 里**没有 path**，
// `Icon` 对未知 name 渲染空 svg —— 即 owner 在 Contacts.html 里看到的就是「只有
// 文字、没有图标」。故这三个 pip 不补图标；`eyeoff` 有 path、真渲染，HiddenPip
// 照原型带图标。

import { EyeOff, Lock, LockOpen, Mars, Sparkles, Venus } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'

import { cn } from '@shared/lib/cn'
import { HoverTip } from '@shared/components/ui/HoverTip'
import type { ContactGender, ContactKind } from '@shared/api/types/contact'

/** 双向条（3px 细条，填充比 = 我发出 / 总往来）——「认识的人」的唯一视觉信号。 */
export function TwoWayBar({
  sent,
  total,
  className
}: {
  sent: number
  total: number
  className?: string
}): React.ReactElement {
  const ratio = total > 0 ? Math.min(1, sent / total) : 0
  return (
    <span
      aria-hidden
      className={cn('block h-[3px] overflow-hidden rounded-full bg-ink-fg/10', className)}
    >
      <span
        className="block h-full rounded-full bg-coral/85"
        style={{ width: `${Math.round(ratio * 100)}%` }}
      />
    </span>
  )
}

type PipTone = 'neutral' | 'ok' | 'info' | 'warn' | 'critical'

/** 原型 `ui.jsx::Pip size="sm"`（10.5px / 2px 5px / 细描边）的仓库映射：
 *  圆角走仓库 pill 惯例（v3 四档圆角里没有 5px 档）。 */
export function ContactPip({
  tone = 'neutral',
  icon,
  title,
  children,
  className
}: {
  tone?: PipTone
  icon?: React.ReactNode
  /** 悬停解释（「框架外」那类需要一句话说清为什么的标记）。 */
  title?: string
  children: React.ReactNode
  className?: string
}): React.ReactElement {
  return (
    <span
      title={title}
      className={cn(
        'inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-px text-micro leading-4',
        // 语义调的底/边比例照原型 `ui.jsx::Pip`（底 12% / 边 25%）。
        tone === 'ok'
          ? 'border-ok/25 bg-ok/[0.12] text-ok'
          : tone === 'info'
            ? 'border-info/25 bg-info/[0.12] text-info'
            : // WP7 治理台的「合并同人」类型 pip 与工具面的「写（轻）」权限档
              // （原型 `SUG_META.merge.tone` / `AGENT_TOOLS[].r` 都是 warn）：同一配方换警示色。
              tone === 'warn'
              ? 'border-warn/25 bg-warn/[0.12] text-warn'
              : // WP6 provenance 的「上次更新失败」（原型 `Pip tone="critical"`）：同一
                // 底 12% / 边 25% 配方换失败色。
                tone === 'critical'
                ? 'border-fail/25 bg-fail/[0.12] text-fail'
                : 'border-ink-border bg-ink-fg/[0.05] text-ink-fg-1',
        className
      )}
    >
      {icon}
      {children}
    </span>
  )
}

/** 原型 `cui.jsx::AiMark` :115-122（sparkles + `--c-ai` 字 / 10% 底 / 25% 边）：
 *  标一处「这不是你填的，是 AI 推断的」。radius 跟随 ContactPip 的既定映射
 *  （v3 无 4/5px 档 → pill）。
 *  消费方：档案头的「职务由画像推断」、组织关系区的「从邮件推断」。 */
export function AiMark({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <span className="inline-flex shrink-0 items-center gap-[3px] rounded-full border border-ai/25 bg-ai/10 px-[5px] py-px text-micro leading-4 text-ai">
      <Sparkles size={9} aria-hidden />
      {children}
    </span>
  )
}

export function KindPip({ kind }: { kind: ContactKind }): React.ReactElement | null {
  const { t } = useTranslation()
  if (kind === 'person') return null
  // 原型 `cui.jsx::KindPip`：list = info 调，robot = neutral 调。
  return (
    <ContactPip tone={kind === 'list' ? 'info' : 'neutral'}>
      {t(`contacts.kind.${kind}`)}
    </ContactPip>
  )
}

export function SelfPip(): React.ReactElement {
  const { t } = useTranslation()
  return <ContactPip tone="ok">{t('contacts.badge.self')}</ContactPip>
}

/** 名字后的性别小图标（列表行与档案头共用）。
 *
 *  🔴 未知（null）**不渲染** —— 「没填」不该占一个位置，否则每行都挂一个灰点。
 *  🔴 颜色克制：中性 `text-ink-fg-3`，不给男女配语义色 —— 那会把 SelfPip / KindPip /
 *  HiddenPip 这些真正要看的状态信号压下去。文案只进 `title` / `aria-label`（悬停可见、
 *  读屏可念），行里不占文本宽度。 */
export function GenderPip({
  gender,
  size = 11
}: {
  gender: ContactGender | null
  size?: number
}): React.ReactElement | null {
  const { t } = useTranslation()
  // 判据写成「是不是这两个值之一」而不是「是不是 null」：`gender` 是后端投影字段，
  // 老后端 / 老缓存里可能整个键都没有。按 null 判会让 undefined 漏进来，渲染出一个
  // `contacts.gender.undefined` 的空标签 + 一个瞎选的图标。
  if (gender !== 'male' && gender !== 'female') return null
  const label = t(`contacts.gender.${gender}`)
  const Icon = gender === 'male' ? Mars : Venus
  return (
    <span
      role="img"
      title={label}
      aria-label={label}
      className="inline-flex shrink-0 text-ink-fg-3"
    >
      <Icon size={size} aria-hidden />
    </span>
  )
}

/** 「框架外」——建议值落在 owner 预设的组织架构框架之外（治理 / 画像两处建议共用）。
 *
 *  🔴 **不是警告**：框架外不等于错，可能只是框架还没补全 → 走中性 pip，不用 warn 色。
 *  真正的拦截态是 blocked（那才是 critical 红）。
 *  🔴 判据写成 `!== true` 而不是 `!value`：`out_of_frame` 是可选键（后端只在 true 时才
 *  写），缺键 / undefined / false 一律不渲染，将来变成三态也不会误显。 */
export function OutOfFrameBadge({ value }: { value: unknown }): React.ReactElement | null {
  const { t } = useTranslation()
  if (value !== true) return null
  return (
    <ContactPip title={t('contacts.badge.outOfFrameHint')}>
      {t('contacts.badge.outOfFrame')}
    </ContactPip>
  )
}

export function HiddenPip(): React.ReactElement {
  const { t } = useTranslation()
  return (
    <ContactPip icon={<EyeOff size={9.5} aria-hidden />}>{t('contacts.badge.hidden')}</ContactPip>
  )
}

/** 详情页分区头（原型 `cui.jsx::SecHead`）：图标 + 标题 + 计数 + 一根填满余宽的细线。
 *  `icon` 是 slot 不是名字 —— 调用方自带 size/色（画像卡的「建议值」要 ai 紫、
 *  「人物轨迹」要 ink-fg-2）。 */
export function SecHead({
  icon,
  title,
  count,
  right,
  className
}: {
  icon?: React.ReactNode
  title: string
  count?: number | string
  right?: React.ReactNode
  className?: string
}): React.ReactElement {
  return (
    <div className={cn('mb-2.5 flex items-center gap-2', className)}>
      {icon}
      <h3 className="shrink-0 text-meta font-semibold tracking-[-0.01em] text-ink-fg">{title}</h3>
      {count !== undefined ? (
        <span className="shrink-0 font-mono text-micro tabular-nums text-ink-fg-3">{count}</span>
      ) : null}
      <span aria-hidden className="h-px min-w-4 flex-1 bg-ink-border-soft" />
      {right}
    </div>
  )
}

/** 没存上的输入：一句状态 + 「重试」。 */
export function UnsavedMark({ onRetry }: { onRetry: () => void }): React.ReactElement {
  const { t } = useTranslation()
  return (
    <span role="status" className="flex shrink-0 items-center gap-1.5 text-aux text-warn">
      {t('contacts.detail.unsaved')}
      <button type="button" onClick={onRetry} className="text-coral hover:opacity-80">
        {t('common.retry')}
      </button>
    </span>
  )
}

/** 一小块内容没读出来：一句话 + 「重新加载」。 */
export function InlineLoadError({
  text,
  onReload
}: {
  text: string
  onReload: () => void
}): React.ReactElement {
  const { t } = useTranslation()
  return (
    <div role="status" className="flex items-center gap-2 py-2 text-meta text-ink-fg-2">
      <span>{text}</span>
      <button type="button" onClick={onReload} className="text-coral hover:opacity-80">
        {t('common.reload')}
      </button>
    </div>
  )
}

/** 字段行尾的锁 pill（已锁定 / 未锁定，点击切换）。 */
export function LockPill({
  locked,
  onToggle,
  disabled
}: {
  locked: boolean
  onToggle: () => void
  disabled?: boolean
}): React.ReactElement {
  const { t } = useTranslation()
  const microCls = useCjkMonoSwap('text-micro')
  return (
    <HoverTip asChild text={locked ? t('contacts.detail.lockHint') : t('contacts.detail.editHint')}>
      <button
        type="button"
        disabled={disabled}
        onClick={onToggle}
        className={cn(
          'inline-flex shrink-0 items-center gap-1 rounded-full border px-1.5 py-px leading-4 transition-colors',
          microCls,
          locked
            ? 'border-ink-border bg-ink-fg/[0.05] text-ink-fg-1 hover:bg-ink-fg/[0.09]'
            : 'border-transparent bg-transparent text-ink-fg-3 hover:bg-ink-3 hover:text-ink-fg-1'
        )}
      >
        {locked ? <Lock size={9.5} /> : <LockOpen size={9.5} />}
        {locked ? t('contacts.detail.locked') : t('contacts.detail.unlocked')}
      </button>
    </HoverTip>
  )
}
