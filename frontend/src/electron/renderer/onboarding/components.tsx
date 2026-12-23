// 引导窗口共用的部件：外框、步骤栏、表单项、提示和底部按钮。按钮、输入框、开关用 components/ui。

/* eslint-disable react-refresh/only-export-components -- 部件和它们的类型、单选卡片的辅助函数放在一起。 */

import {
  cloneElement,
  isValidElement,
  useId,
  type ButtonHTMLAttributes,
  type KeyboardEvent,
  type ReactNode
} from 'react'

import {
  ArchiveIcon,
  ArrowLeftIcon,
  ArrowRightIcon,
  Calendar,
  Check,
  ChevronRight,
  Clock,
  DatabaseIcon,
  DownloadIcon,
  ExternalLink,
  Folder,
  InboxIcon,
  Info,
  KeyIcon,
  LayersIcon,
  Loader2,
  Lock,
  MailIcon,
  PlugIcon,
  RefreshCwIcon,
  RocketIcon,
  SendIcon,
  ServerIcon,
  Sparkles,
  TriangleAlert,
  X
} from '@shared/components/icons'
import { Button } from '@shared/components/ui/button'
import { Input } from '@shared/components/ui/input'
import { cn } from '@shared/lib/cn'

/* ─── 图标 ─────────────────────────────────────────────────────────────────── */
const ICONS = {
  alert: TriangleAlert,
  archive: ArchiveIcon,
  arrowLeft: ArrowLeftIcon,
  arrowRight: ArrowRightIcon,
  calendar: Calendar,
  check: Check,
  chevron: ChevronRight,
  clock: Clock,
  database: DatabaseIcon,
  download: DownloadIcon,
  external: ExternalLink,
  folder: Folder,
  inbox: InboxIcon,
  info: Info,
  key: KeyIcon,
  layers: LayersIcon,
  loader: Loader2,
  lock: Lock,
  mail: MailIcon,
  plug: PlugIcon,
  refresh: RefreshCwIcon,
  rocket: RocketIcon,
  send: SendIcon,
  server: ServerIcon,
  spark: Sparkles,
  x: X
}

export type IconName = keyof typeof ICONS

export interface IconProps {
  name: IconName
  size?: number
  className?: string
}

/** `loader` 表示进行中，自己会转。 */
export function Icon({ name, size = 16, className }: IconProps): React.JSX.Element {
  const Glyph = ICONS[name]
  return (
    <Glyph
      size={size}
      strokeWidth={1.75}
      className={cn(
        'shrink-0',
        name === 'loader' && 'animate-spin motion-reduce:animate-none',
        className
      )}
      aria-hidden
    />
  )
}

/** 居中页面和出错页面标题上方的大图标。 */
export function HeroIcon({
  name,
  tone = 'neutral'
}: {
  name: IconName
  tone?: 'neutral' | 'fail'
}): React.JSX.Element {
  return (
    <span
      className={cn(
        'mb-4 grid size-12 shrink-0 place-items-center rounded-[var(--r-card)] bg-ink-3',
        tone === 'fail' ? 'text-fail' : 'text-ink-fg-1'
      )}
    >
      <Icon name={name} size={24} />
    </span>
  )
}

/* ─── OnboardingShell — real-window outer frame (no fake chrome) ──────────── */
export interface OnboardingShellProps {
  title: string
  children: ReactNode
}

export function OnboardingShell({ title, children }: OnboardingShellProps): React.JSX.Element {
  return (
    <div className="ob">
      <div className="ob-titlebar">
        <span className="ob-title">{title}</span>
      </div>
      <div className="ob-body">{children}</div>
    </div>
  )
}

/* ─── Step rail (left) ────────────────────────────────────────────────────── */
export interface StepDef {
  key: string
  label: string
}

export interface StepRailProps {
  steps: StepDef[]
  current: number
  brand?: string
  /** 传了才能点回前面的步骤；配置提交之后不要传。 */
  onSelect?: (index: number) => void
}

export function StepRail({
  steps,
  current,
  brand = 'MailAgent',
  onSelect
}: StepRailProps): React.JSX.Element {
  return (
    <div className="step-rail">
      <div className="px-2.5 mb-5">
        <div className="text-body font-semibold text-ink-fg">{brand}</div>
        <div className="text-aux text-ink-fg-2">设置向导</div>
      </div>
      <div className="flex-1">
        {steps.map((s, i) => {
          const state = i < current ? 'done' : i === current ? 'active' : ''
          const content = (
            <>
              <span className="dot">{i < current ? <Icon name="check" size={12} /> : i + 1}</span>
              <span className="lbl">{s.label}</span>
            </>
          )
          return (
            <div key={s.key}>
              {onSelect && i < current ? (
                <button type="button" className={`step-item ${state}`} onClick={() => onSelect(i)}>
                  {content}
                </button>
              ) : (
                <div
                  className={`step-item ${state}`}
                  aria-current={i === current ? 'step' : undefined}
                >
                  {content}
                </div>
              )}
              {i < steps.length - 1 && <div className="step-connector" />}
            </div>
          )
        })}
      </div>
      <div className="px-2.5 pt-3 mt-auto">
        <div className="text-aux text-ink-fg-3">数据保存在这台电脑上</div>
      </div>
    </div>
  )
}

/* ─── Form field ──────────────────────────────────────────────────────────── */
export interface FieldProps {
  label?: ReactNode
  icon?: IconName
  required?: boolean
  hint?: ReactNode
  error?: ReactNode
  warn?: ReactNode
  children: ReactNode
}

export function Field({
  label,
  icon,
  required,
  hint,
  error,
  warn,
  children
}: FieldProps): React.JSX.Element {
  const inputId = useId()
  // 内容就是一个输入框时，标题和它关联；下拉框和组合内容由调用方自己写 aria-label。
  const input =
    isValidElement<{ id?: string }>(children) && children.type === Input ? children : null
  const Label = input ? 'label' : 'div'
  return (
    <div>
      {label && (
        <Label className="fld-label" htmlFor={input ? inputId : undefined}>
          {icon && <Icon name={icon} size={14} className="text-ink-fg-2" />}
          {label}
          {required && <span className="text-ink-fg-2">*</span>}
        </Label>
      )}
      {input ? cloneElement(input, { id: inputId }) : children}
      {error && (
        <div className="fld-err">
          <Icon name="alert" size={13} /> {error}
        </div>
      )}
      {warn && !error && (
        <div className="fld-warn">
          <Icon name="alert" size={13} /> {warn}
        </div>
      )}
      {hint && !error && !warn && <div className="fld-hint">{hint}</div>}
    </div>
  )
}

/* ─── Multi-select chips ──────────────────────────────────────────────────── */
export interface ChipSelectProps {
  options: string[]
  value: string[]
  onChange: (next: string[]) => void
}

export function ChipSelect({ options, value, onChange }: ChipSelectProps): React.JSX.Element {
  const toggle = (v: string): void => {
    if (value.includes(v)) onChange(value.filter((x) => x !== v))
    else onChange([...value, v])
  }
  return (
    <div className="flex flex-wrap gap-2">
      {options.map((o) => {
        const on = value.includes(o)
        return (
          <button
            key={o}
            className={`chip-sel ${on ? 'on' : ''}`}
            onClick={() => toggle(o)}
            type="button"
          >
            {on && <Icon name="check" size={13} />}
            {o}
          </button>
        )
      })}
    </div>
  )
}

/* ─── Radio cards ─────────────────────────────────────────────────────────── */
/** 单选卡片的语义；Tab 只停在选中的那张上，方向键换选（见 moveRadio）。 */
export function radioProps(
  checked: boolean
): Pick<ButtonHTMLAttributes<HTMLButtonElement>, 'type' | 'role' | 'aria-checked' | 'tabIndex'> {
  return {
    type: 'button',
    role: 'radio',
    'aria-checked': checked,
    tabIndex: checked ? 0 : -1
  }
}

/** radiogroup 的 onKeyDown：方向键选中相邻的一张，并把焦点移过去。 */
export function moveRadio<T>(
  e: KeyboardEvent<HTMLElement>,
  options: readonly T[],
  current: T,
  select: (next: T) => void
): void {
  const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[e.key]
  if (step === undefined) return
  e.preventDefault()
  const index = (options.indexOf(current) + step + options.length) % options.length
  select(options[index])
  e.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')[index]?.focus()
}

/* ─── Progress bar ────────────────────────────────────────────────────────── */
export interface ProgressBarProps {
  value?: number
  indeterminate?: boolean
}

export function ProgressBar({ value = 0, indeterminate }: ProgressBarProps): React.JSX.Element {
  return (
    <div className="pbar">
      <div
        className={`pbar-fill ${indeterminate ? 'indeterminate' : ''}`}
        style={{ width: indeterminate ? undefined : `${value}%` }}
      />
    </div>
  )
}

/* ─── Banner ──────────────────────────────────────────────────────────────── */
export type BannerKind = 'info' | 'warn' | 'fail'

export interface BannerProps {
  kind?: BannerKind
  icon?: IconName
  children: ReactNode
}

const BANNER_ICON: Record<BannerKind, { name: IconName; className: string }> = {
  info: { name: 'info', className: 'text-ink-fg-2' },
  warn: { name: 'alert', className: 'text-warn' },
  fail: { name: 'alert', className: 'text-fail' }
}

export function Banner({ kind = 'info', icon, children }: BannerProps): React.JSX.Element {
  const { name, className } = BANNER_ICON[kind]
  return (
    <div className="banner">
      <Icon name={icon ?? name} className={cn('mt-0.5', className)} />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  )
}

/* ─── Footer nav ──────────────────────────────────────────────────────────── */
export interface WizFooterProps {
  onBack?: (() => void) | null
  onNext?: (() => void) | null
  nextLabel?: string
  backLabel?: string
  nextDisabled?: boolean
  /** 还不能继续的原因，显示在主按钮左边。传了它时按钮仍能聚焦和点击，
   *  由 onNext 自己判断能不能继续，并指出差在哪里。 */
  blockedReason?: string
  nextIcon?: IconName | null
  busy?: boolean
  left?: ReactNode
  secondary?: ReactNode
}

/** 放在向导的 <form> 里：主按钮是表单的默认按钮，在输入框里按回车等于点它，禁用时不触发。
 *  所以同一步里其他按钮都要写 type="button"，否则回车会点到排在前面的那个。 */
export function WizFooter({
  onBack,
  onNext,
  nextLabel = '下一步',
  backLabel = '上一步',
  nextDisabled,
  blockedReason,
  nextIcon = 'arrowRight',
  busy,
  left,
  secondary
}: WizFooterProps): React.JSX.Element {
  const reasonId = useId()
  return (
    <div className="wiz-footer">
      {onBack ? (
        <Button type="button" variant="secondary" onClick={onBack}>
          <Icon name="arrowLeft" /> {backLabel}
        </Button>
      ) : (
        <span />
      )}
      {left}
      <div className="ml-auto flex items-center gap-2">
        {secondary}
        <div id={reasonId} aria-live="polite">
          {blockedReason && (
            <div className="fld-err" style={{ marginTop: 0 }}>
              <Icon name="alert" size={13} /> {blockedReason}
            </div>
          )}
        </div>
        {onNext && (
          <Button
            type="submit"
            className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50"
            onClick={onNext}
            disabled={nextDisabled || busy}
            aria-disabled={blockedReason ? true : undefined}
            aria-describedby={blockedReason ? reasonId : undefined}
          >
            {busy ? <Icon name="loader" /> : null}
            {nextLabel}
            {!busy && nextIcon && <Icon name={nextIcon} />}
          </Button>
        )}
      </div>
    </div>
  )
}
