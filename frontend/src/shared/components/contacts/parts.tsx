// 通讯录列表和档案页共用的小件：标签、分区标题、锁、加载失败。

import { useTranslation } from 'react-i18next'

import type { ContactGender, ContactKind } from '@shared/api/types/contact'
import { LockIcon, LockOpenIcon, Mars, SparklesIcon, Venus } from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { cn } from '@shared/lib/cn'

type PipTone = 'neutral' | 'info' | 'warn' | 'critical'

const PIP_TONE: Record<PipTone, string> = {
  neutral: 'bg-ink-fg/[0.06] text-ink-fg-1',
  info: 'bg-ink-fg/[0.06] text-ink-fg-1',
  warn: 'bg-warn/10 text-warn',
  critical: 'bg-fail/10 text-fail'
}

/** 贴在名字、字段后面的小标签：只展示，不能点。 */
export function ContactPip({
  tone = 'neutral',
  icon,
  title,
  children,
  className
}: {
  tone?: PipTone
  icon?: React.ReactNode
  /** 悬停解释。 */
  title?: string
  children: React.ReactNode
  className?: string
}): React.ReactElement {
  return (
    <span
      title={title}
      className={cn(
        'inline-flex h-5 shrink-0 items-center gap-1 rounded-[var(--r-tag)] px-1.5 text-aux font-normal',
        PIP_TONE[tone],
        className
      )}
    >
      {icon}
      {children}
    </span>
  )
}

/** 标一处「这不是手工填的，是 AI 推断的」。 */
export function AiMark({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <span className="inline-flex shrink-0 items-center gap-1 text-aux text-ink-fg-2">
      <SparklesIcon size={12} active={false} aria-hidden />
      {children}
    </span>
  )
}

export function KindPip({ kind }: { kind: ContactKind }): React.ReactElement | null {
  const { t } = useTranslation()
  if (kind === 'person') return null
  return <ContactPip>{t(`contacts.kind.${kind}`)}</ContactPip>
}

export function SelfPip(): React.ReactElement {
  const { t } = useTranslation()
  return <ContactPip>{t('contacts.badge.self')}</ContactPip>
}

/** 名字后的性别小图标。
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
  return <ContactPip>{t('contacts.badge.hidden')}</ContactPip>
}

/** 分区标题：标题、数量，右侧放这一区的操作。 */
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
    <div className={cn('mb-1 flex min-h-7 items-center gap-2', className)}>
      {icon}
      <h3 className="shrink-0 text-aux font-semibold text-ink-fg">
        {title}
        {count !== undefined ? <span className="tabular-nums"> · {count}</span> : null}
      </h3>
      <span className="min-w-0 flex-1" />
      {right}
    </div>
  )
}

/** 标签在左、内容在右的一行。同一区里标签列等宽。 */
export function LabeledRow({
  label,
  children,
  className
}: {
  label: React.ReactNode
  children: React.ReactNode
  className?: string
}): React.ReactElement {
  return (
    <div className={cn('flex gap-3 py-1 text-aux', className)}>
      <span className="w-20 shrink-0 text-ink-fg-2">{label}</span>
      <div className="min-w-0 flex-1 text-ink-fg [text-wrap:pretty]">{children}</div>
    </div>
  )
}

/** 没存上的输入：一句状态 + 「重试」。 */
export function UnsavedMark({ onRetry }: { onRetry: () => void }): React.ReactElement {
  const { t } = useTranslation()
  return (
    <span role="status" className="flex shrink-0 items-center gap-1.5 text-aux text-warn">
      {t('contacts.detail.unsaved')}
      <Button type="button" variant="link" onClick={onRetry} className="h-6 px-0">
        {t('common.retry')}
      </Button>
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
    <div role="status" className="flex items-center gap-2 py-2 text-aux text-ink-fg-2">
      <span>{text}</span>
      <Button type="button" variant="link" onClick={onReload} className="h-6 px-0">
        {t('common.reload')}
      </Button>
    </div>
  )
}

/** 字段行尾的锁：只有图标，含义在提示和读屏名字里。锁着的深，没锁的浅。 */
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
  const Icon = locked ? LockIcon : LockOpenIcon
  return (
    <HoverTip
      asChild
      text={locked ? t('contacts.detail.lockHint') : t('contacts.detail.unlockedHint')}
    >
      <Button
        type="button"
        variant="ghost"
        size="sm"
        disabled={disabled}
        onClick={onToggle}
        aria-pressed={locked}
        aria-label={t(locked ? 'contacts.detail.locked' : 'contacts.detail.unlocked')}
        className={cn(
          'size-6 shrink-0 px-0 [&_svg]:size-3.5',
          locked ? 'text-ink-fg-1' : 'text-ink-fg-3'
        )}
      >
        <Icon />
      </Button>
    </HoverTip>
  )
}
