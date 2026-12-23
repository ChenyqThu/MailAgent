// Connectors 配置台的小型 UI 原语（Lane B）。
//
//   · SegIconSelect —— 三档图标单选的通用件：connector 的 auto/ask/off 与内置工具的
//     ask/auto/deny 是**两条不同的轴**（off 作用在注册面、deny 同理，但值域与词表不同），
//     这里只统一「authored `.seg` + `.on` + disabled 形态」这层壳，值域由调用方给。
//     不用 `ui/segmented` 是因为它没有 disabled 形态，而 orphan / 不可配置行**必须**
//     渲染成禁用而不是消失。
//   · BulkMenu —— 组头右侧的组级批量下拉（走既有 bulk 端点，items 由调用方给）。
//   · ToolCategoryGroup —— 可折叠的工具类别组。🔴 owner 拍板：**每个类别默认折叠**，
//     点组头单独展开（参考 LobeHub 截图里是展开的，我们要更收敛的默认态）。展开态受控
//     （expanded/onToggle）——「sync 发现 orphan 自动展开那一组」这类语义需要外部写入。

import * as React from 'react'
import { useTranslation } from 'react-i18next'

import { ChevronDown } from '@shared/components/icons'
import { cn } from '@shared/lib/cn'
import { describeError } from '@shared/lib/describeError'
import { CopyDetailsButton } from '@shared/components/feedback/QueryErrorState'
import { Button } from '@shared/components/ui/button'
import { CollapseChevron, CollapsibleRegion } from '@shared/components/ui/collapsible'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Popmenu } from '@shared/components/ui/Popmenu'
import { Surface } from '@shared/components/ui/Surface'

import { connectorErrorText } from './consoleShared'

export interface SegOption<T extends string> {
  value: T
  label: string
  icon: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' | 'false' }>
}

export function SegIconSelect<T extends string>({
  value,
  options,
  disabled,
  ariaLabel,
  onChange
}: {
  value: T
  options: readonly SegOption<T>[]
  disabled: boolean
  ariaLabel: string
  onChange(next: T): void
}): React.ReactElement {
  return (
    <div className="seg shrink-0" role="group" aria-label={ariaLabel}>
      {options.map((opt) => {
        const Icon = opt.icon
        return (
          <HoverTip key={opt.value} text={opt.label} portal>
            <button
              type="button"
              disabled={disabled}
              aria-pressed={value === opt.value}
              aria-label={opt.label}
              onClick={() => {
                if (opt.value !== value) onChange(opt.value)
              }}
              className={cn(
                'h-6 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70',
                value === opt.value && 'on',
                disabled && 'cursor-not-allowed opacity-50 hover:text-ink-fg-2'
              )}
            >
              <Icon className="size-3.5" aria-hidden="true" />
            </button>
          </HoverTip>
        )
      })}
    </div>
  )
}

export interface BulkMenuItem {
  key: string
  label: string
  icon?: React.ComponentType<{ className?: string; 'aria-hidden'?: boolean | 'true' | 'false' }>
}

export function BulkMenu({
  ariaLabel,
  items,
  onApply
}: {
  ariaLabel: string
  items: readonly BulkMenuItem[]
  onApply(key: string): void
}): React.ReactElement {
  const { t } = useTranslation()
  const [open, setOpen] = React.useState(false)
  const triggerRef = React.useRef<HTMLButtonElement>(null)
  return (
    <>
      <Button
        ref={triggerRef}
        size="sm"
        variant="ghost"
        aria-label={ariaLabel}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        className="h-6 gap-1 px-1.5 font-normal text-ink-fg-2"
      >
        {t('settings.connectors.tools.bulk.label')}
        <ChevronDown aria-hidden="true" />
      </Button>
      <Popmenu
        open={open}
        onClose={() => setOpen(false)}
        ariaLabel={ariaLabel}
        items={items.map(({ key, label, icon: Icon }) => ({
          kind: 'action' as const,
          id: key,
          label,
          icon: Icon ? <Icon className="size-3.5 text-ink-fg-2" aria-hidden="true" /> : undefined,
          onSelect: () => onApply(key)
        }))}
        triggerRef={triggerRef}
        align="end"
        width={200}
        portal
      />
    </>
  )
}

/** 某一块没读出来：原因、重新加载、复制详情。 */
export function LoadFailure({
  title,
  error,
  onReload
}: {
  title: string
  error: unknown
  onReload(): void
}): React.ReactElement {
  const { t } = useTranslation()
  const { message, details } = describeError(error, t)
  return (
    <Surface role="alert" className="min-w-0 px-2 py-2 text-aux text-fail">
      <p className="font-semibold">{title}</p>
      <p>{connectorErrorText(error, t) ?? message}</p>
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
        <Button size="sm" variant="secondary" onClick={onReload}>
          {t('common.reload')}
        </Button>
        {details !== '' ? <CopyDetailsButton details={details} /> : null}
      </div>
    </Surface>
  )
}

/** 表单没提交成功：原因和「复制详情」。 */
export function SubmitError({ error }: { error: unknown }): React.ReactElement {
  const { t } = useTranslation()
  const { message, details } = describeError(error, t)
  return (
    <Surface role="alert" className="text-aux text-fail">
      <p>{connectorErrorText(error, t) ?? message}</p>
      {details !== '' ? (
        <div className="mt-1">
          <CopyDetailsButton details={details} />
        </div>
      ) : null}
    </Surface>
  )
}

/** 可折叠工具类别组：组头 = 折叠开关（chevron + 类别名 + 数量）+ 右侧批量下拉。
 *  批量下拉是组头的**兄弟**而不是孩子 —— 嵌套 button 是非法 DOM，也会让点批量误触折叠。 */
export function ToolCategoryGroup({
  id,
  expanded,
  onToggle,
  label,
  count,
  bulk,
  children
}: {
  id: string
  expanded: boolean
  onToggle(): void
  label: string
  count: number
  bulk?: React.ReactNode
  children: React.ReactNode
}): React.ReactElement {
  return (
    <div className="pt-2">
      <div className="flex items-center justify-between gap-3 border-b border-[var(--hairline)] pb-1">
        <button
          type="button"
          aria-expanded={expanded}
          aria-controls={id}
          onClick={onToggle}
          className="-mx-1 flex min-h-6 min-w-0 flex-1 items-center gap-1.5 rounded-[var(--r-ctl)] px-1 text-left transition-colors duration-fast hover:bg-ink-fg/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
        >
          <CollapseChevron expanded={expanded} size={14} className="text-ink-fg-2" />
          <span className="text-aux font-semibold text-ink-fg">{label}</span>
          <span className="text-aux tabular-nums text-ink-fg-2">{count}</span>
        </button>
        {bulk}
      </div>
      <CollapsibleRegion expanded={expanded} id={id}>
        {children}
      </CollapsibleRegion>
    </div>
  )
}
