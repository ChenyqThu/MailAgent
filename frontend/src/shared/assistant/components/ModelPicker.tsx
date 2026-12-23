// 模型和思考强度选择器，两个 composer 共用一个组件（'chip' = AI 对话输入框，'icon' = ThreadComposer）。
//
// 弹层三段：上面搜索（跨全部厂商）；中间左侧一栏模型厂商、右侧当前厂商的模型；底部思考强度滑块。
// 点模型立即生效、弹层不关，好接着调强度；点外面、Esc、在搜索里回车才关，关了焦点回到输入框。
// 选中值是完整 providerRef（`providerId:modelId`）。
//
// 🔴 厂商归属由模型目录定（`catalogMeta.catalogProviderId`），不看它挂在哪家服务商下面：中转会把
// gpt 挂在 protocol=anthropic 的服务商里，只看 providerId/protocol 会给 GPT 打 Anthropic 的标。
// 组标题除外，它说的是服务商本身，见 groupCatalogProviderId。
//
// 弹层锚在整条工具条的右缘（包裹层不设 relative），窄侧栏里 `max-w-full` 收到工具条的宽度，不会越界。
// 能力卡不受这条约束：它 portal 到 body，按视口定位（见 ModelDetailCard）。

import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useRouter } from '@tanstack/react-router'
import { Check, ChevronDown, Search, Settings2 } from 'lucide-react'

import { cn } from '@shared/lib/cn'
import { DUR } from '@shared/lib/gsap'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Slider } from '@shared/components/ui/slider'
import { useExitAnimation } from '@shared/hooks/useExitAnimation'
import { useMenuKeyboard } from '@shared/hooks/useMenuKeyboard'
import { ProviderBrandIcon } from '@shared/components/icons/providers'
import {
  AI_TAB_ANCHOR_IDS,
  llmProviderAnchorId,
  scrollToAnchorWhenReady
} from '@shared/components/settings/aiTabAnchors'
import {
  DEFAULT_PROVIDER_ID,
  refProviderId,
  stripProviderPrefix
} from '@shared/hooks/useLlmProviders'
import type { ComposerEffortControl } from '@shared/hooks/useComposerEffort'
import { groupComposerModels, type ComposerModelOption } from '@shared/hooks/useComposerModels'

import { ModelDetailCard } from './ModelDetailCard'
import { formatTokens, type ModelDetailAnchor } from './modelDetailCard.lib'
import {
  composerInput,
  groupCatalogProviderId,
  groupModelsByVendor,
  modelListHeight,
  modelVendorKey,
  sliderStopLeft,
  withCurrentModel
} from './modelPicker.lib'
import type { ChatComposerControls } from './composerControlsContext'

/** 弹层底部的思考强度：一格一档。 */
function EffortRow({ control }: { control: ComposerEffortControl }): React.JSX.Element {
  const { t } = useTranslation()
  const { options, applicable, selected, defaultTier } = control
  const label = t('chat.effort.label')
  const tier = t(`chat.effort.tier.${selected}`)
  const at = Math.max(0, options.indexOf(selected))
  const note = !applicable
    ? t('chat.effort.unsupported')
    : control.passthroughUnknown
      ? t('chat.effort.hedge')
      : null
  return (
    <div className="border-t border-ink-border-soft px-3">
      <div className="flex h-[38px] items-center gap-2 text-aux">
        <span className="shrink-0 text-ink-fg-2">{label}</span>
        {applicable && (
          <span className="min-w-0 truncate text-ink-fg">
            {tier}
            {selected === defaultTier && (
              <span className="ml-1.5 text-ink-fg-3">{t('chat.effort.default')}</span>
            )}
          </span>
        )}
        <div className="relative ml-auto w-[132px] shrink-0">
          <Slider
            aria-label={label}
            aria-valuetext={applicable ? tier : undefined}
            min={0}
            max={Math.max(1, options.length - 1)}
            step={1}
            value={[applicable ? at : 0]}
            disabled={!applicable}
            onValueChange={([next]) => {
              const picked = options[next ?? 0]
              if (picked !== undefined && picked !== selected) control.onSelect(picked)
            }}
            className={cn('h-7', !applicable && 'opacity-50')}
          />
          {applicable &&
            options.map((option, i) => (
              <span
                key={option}
                aria-hidden
                data-default={option === defaultTier || undefined}
                className="pointer-events-none absolute top-[21px] h-1 w-px -translate-x-1/2 bg-ink-fg-3/40 data-[default]:h-1.5 data-[default]:w-[2px] data-[default]:bg-ink-fg-2"
                style={{ left: sliderStopLeft(i, options.length) }}
              />
            ))}
        </div>
      </div>
      {note !== null && <p className="pb-2 text-aux leading-snug text-ink-fg-3">{note}</p>}
    </div>
  )
}

export function ModelPicker({
  controls,
  variant
}: {
  controls: ChatComposerControls
  variant: 'icon' | 'chip'
}): React.JSX.Element | null {
  const { t } = useTranslation()
  // 🔴 `useRouter({ warn: false })` 而不是 `useNavigate()`：后者在没有 RouterProvider 的树里会
  // console.warn，而两个 composer 的单测正是这样渲染的。拿不到就不渲染齿轮，不留一个点了会炸的按钮。
  const router = useRouter({ warn: false })
  const [open, setOpen] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const activeRowRef = useRef<HTMLButtonElement>(null)
  const { shouldRender, scopeRef: menuRef } = useExitAnimation<HTMLDivElement>(open, {
    backdrop: false,
    from: { autoAlpha: 0, y: 4, scale: 0.98, transformOrigin: 'bottom right' },
    enterDuration: DUR.fast
  })
  const triggerRef = useRef<HTMLButtonElement>(null)
  // 关闭后焦点回到输入框（没有输入框的场地回到触发按钮）。
  const returnFocusRef = useMemo(
    () => ({
      get current(): Pick<HTMLElement, 'focus'> | null {
        return composerInput(ref.current) ?? triggerRef.current
      }
    }),
    []
  )
  const onMenuKeyDown = useMenuKeyboard({ open, menuRef, triggerRef: returnFocusRef })
  const [filter, setFilter] = useState('')
  /** 图标栏停在哪一家；null = 当前模型的那家。 */
  const [browsed, setBrowsed] = useState<string | null>(null)
  const openMenu = (): void => {
    setFilter('')
    setBrowsed(null)
    setOpen(true)
  }
  // hover 能力卡：{ ref, anchor } —— anchor 在 mouseenter 那一刻从弹层 rect 量一次。
  const [hovered, setHovered] = useState<{ ref: string; anchor: ModelDetailAnchor } | null>(null)

  // 关菜单**恒**走这里：hover 卡是 portal 到 body 的，它的 anchor 是上次量的弹层 rect ——
  // 忘了清，下次开菜单会先闪一张贴在旧位置的卡。
  const closeMenu = (): void => {
    setOpen(false)
    setHovered(null)
  }

  useEffect(() => {
    if (!open) return undefined
    const onDoc = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false)
        setHovered(null)
        // 点在空白处时，浏览器在这次 mousedown 之后会把焦点交给 body，等它做完再还给输入框；
        // 点的是别的控件就不抢。
        setTimeout(() => {
          if (document.activeElement === document.body) returnFocusRef.current?.focus()
        }, 0)
      }
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') {
        setOpen(false)
        setHovered(null)
      }
    }
    document.addEventListener('mousedown', onDoc)
    document.addEventListener('keydown', onKey)
    return (): void => {
      document.removeEventListener('mousedown', onDoc)
      document.removeEventListener('keydown', onKey)
    }
  }, [open, returnFocusRef])

  // 打开时把选中项滚进视野。`block: 'nearest'`：已经可见时不动，避免开一次弹层就抖一下。
  useEffect(() => {
    if (!open) return
    activeRowRef.current?.scrollIntoView({ block: 'nearest' })
  }, [open])

  const current = controls.model
  const { options, orphanRef } = useMemo(
    () => withCurrentModel(controls.availableModels, current),
    [controls.availableModels, current]
  )
  const providers = useMemo(() => groupComposerModels(options), [options])
  const vendors = useMemo(() => groupModelsByVendor(options), [options])
  const activeOption = options.find((o) => o.ref === current) ?? null
  const hoveredOption = hovered ? (options.find((o) => o.ref === hovered.ref) ?? null) : null

  if (controls.availableModels.length === 0) return null

  const needle = filter.trim().toLowerCase()
  // 默认服务商的模型排在前面，和列表里的顺序一致。
  const found = providers
    .flatMap((g) => g.options)
    .filter(
      (o) => o.displayName.toLowerCase().includes(needle) || o.ref.toLowerCase().includes(needle)
    )
  const searching = needle !== ''
  const vendorKey = browsed ?? (activeOption ? modelVendorKey(activeOption) : null)
  const vendor = vendors.find((v) => v.key === vendorKey) ?? vendors[0]!
  const showRail = vendors.length > 1 && !searching
  // 只有一家服务商时不摆小标题。
  const headings = providers.length > 1

  const disabled = controls.modelPickerDisabled
  const label = t('chat.composer.model')
  const effort = controls.effort?.applicable === true ? controls.effort : null
  const effortText = effort && t(`chat.effort.tier.${effort.selected}`)
  // 触发器文案：优先富元数据的 displayName，其次去前缀的裸 id，最后「切换模型」占位。
  const activeText = activeOption?.displayName ?? (current ? stripProviderPrefix(current) : label)
  const tip = disabled
    ? t('chat.composer.modelHint')
    : effortText === null
      ? t('chat.composer.modelTip', { model: activeText })
      : t('chat.composer.modelTipWithEffort', { model: activeText, tier: effortText })

  const groupLabel = (providerId: string, providerLabel: string | null): string => {
    if (providerLabel) return providerLabel
    if (providerId === DEFAULT_PROVIDER_ID) return t('settings.providers.group.default')
    return providerId
  }

  /** 组标题齿轮：跳设置-AI 的**这一家** provider 卡（找不到就退到「模型服务」整区 —— 卡可能
   *  刚被删）。 */
  const openProviderSettings = (providerId: string): void => {
    if (!router) return
    closeMenu()
    void router.navigate({ to: '/settings', search: { tab: 'ai', section: 'providers' } })
    scrollToAnchorWhenReady(llmProviderAnchorId(providerId), AI_TAB_ANCHOR_IDS.modelServices)
  }

  const showCard = (optionRef: string): void => {
    const menu = menuRef.current?.getBoundingClientRect()
    if (!menu) return
    setHovered({
      ref: optionRef,
      anchor: { menu: { left: menu.left, right: menu.right, bottom: menu.bottom } }
    })
  }

  const focusRow = (): void => {
    const menu = menuRef.current
    const row =
      menu?.querySelector<HTMLElement>('[role="menuitemradio"][aria-checked="true"]') ??
      menu?.querySelector<HTMLElement>('[role="menuitemradio"]')
    row?.focus()
  }
  const onRailKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    const at = vendors.indexOf(vendor)
    const next = {
      ArrowDown: (at + 1) % vendors.length,
      ArrowUp: (at - 1 + vendors.length) % vendors.length,
      Home: 0,
      End: vendors.length - 1
    }[e.key]
    if (next !== undefined) {
      e.preventDefault()
      setBrowsed(vendors[next]!.key)
      e.currentTarget.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus()
    } else if (e.key === 'ArrowRight') {
      e.preventDefault()
      focusRow()
    }
  }
  const onListKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    if (e.key === 'ArrowLeft' && showRail) {
      e.preventDefault()
      menuRef.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus()
      return
    }
    onMenuKeyDown(e)
  }

  const rows = searching ? found : vendor.groups.flatMap((g) => g.options)
  // Tab 只在列表里停一次：选中的那行，没有就第一行。
  const tabStop = rows.find((o) => o.ref === current) ?? rows[0]
  const row = (option: ComposerModelOption): React.JSX.Element => {
    const active = option.ref === current
    return (
      <button
        key={option.ref}
        ref={active ? activeRowRef : undefined}
        type="button"
        role="menuitemradio"
        aria-checked={active}
        tabIndex={option === tabStop ? 0 : -1}
        onClick={() => controls.onModelChange(option.ref)}
        onMouseEnter={() => showCard(option.ref)}
        onFocus={() => showCard(option.ref)}
        className={cn(
          'flex h-9 w-full items-center gap-2 rounded-[var(--r-tag)] px-2 text-left text-aux text-ink-fg transition-colors duration-fast',
          active ? 'bg-ink-fg/[0.07]' : 'hover:bg-ink-fg/[0.05]'
        )}
      >
        {searching && (
          <ProviderBrandIcon
            catalogProviderId={option.catalogMeta?.catalogProviderId}
            providerId={option.providerId}
            protocol={option.protocol}
            className="size-[14px]"
          />
        )}
        <span className="min-w-0 flex-1 truncate" title={option.ref}>
          {option.displayName}
          {option.ref === orphanRef && (
            <span className="ml-1 text-ink-fg-3">{t('settings.ai.enabledModels.notEnabled')}</span>
          )}
        </span>
        {/* 同一个模型可能挂在几家服务商下，搜索结果没有小标题，写在行里。 */}
        {searching && headings && (
          <span className="max-w-[88px] shrink-0 truncate text-ink-fg-3">
            {groupLabel(option.providerId, option.providerLabel)}
          </span>
        )}
        {option.contextWindow !== null && (
          <span
            className="shrink-0 text-micro tabular-nums text-ink-fg-3"
            title={t('chat.composer.modelContext', { tokens: option.contextWindow })}
          >
            {formatTokens(option.contextWindow)}
          </span>
        )}
        <Check
          size={14}
          strokeWidth={2}
          className={cn('shrink-0 text-ink-fg', !active && 'invisible')}
        />
      </button>
    )
  }

  const trigger = (
    <button
      ref={triggerRef}
      type="button"
      data-composer-picker="model"
      disabled={disabled}
      onClick={() => !disabled && (open ? closeMenu() : openMenu())}
      aria-label={label}
      aria-expanded={open}
      aria-haspopup="dialog"
      className={cn(
        variant === 'icon'
          ? 'grid h-7 w-7 place-items-center rounded-md transition-colors duration-fast'
          : 'flex h-7 min-w-0 items-center gap-1.5 rounded-[var(--r-ctl)] px-1.5 text-aux transition-colors duration-fast',
        disabled
          ? 'cursor-not-allowed text-ink-fg-3 opacity-50'
          : open
            ? 'bg-ink-4 text-ink-fg'
            : 'text-ink-fg-2 hover:bg-ink-4 hover:text-ink-fg'
      )}
    >
      <ProviderBrandIcon
        catalogProviderId={activeOption?.catalogMeta?.catalogProviderId}
        providerId={activeOption?.providerId ?? (current ? refProviderId(current) : null)}
        protocol={activeOption?.protocol}
        className="size-[14px]"
      />
      {variant === 'chip' && (
        <>
          <span className="min-w-0 max-w-[180px] truncate">{activeText}</span>
          {effortText !== null && <span className="shrink-0 text-ink-fg-3">{effortText}</span>}
          <ChevronDown size={13} strokeWidth={2} className="shrink-0 opacity-60" />
        </>
      )}
    </button>
  )

  return (
    // 🔴 包裹层也要能收缩：它是工具条那行的 flex item，默认 `min-width:auto` 会把整颗按钮钉在
    // max-content 宽度，里面的 truncate 永远不触发。
    <div className={variant === 'chip' ? 'min-w-0' : 'shrink-0'} ref={ref}>
      <HoverTip text={tip} side="top" portal className="max-w-full">
        {trigger}
      </HoverTip>
      {shouldRender && (
        <div
          ref={menuRef}
          role="dialog"
          aria-label={label}
          className="glass-pop absolute bottom-full right-0 z-50 mb-1.5 w-[320px] max-w-full rounded-[var(--r-ctl)]"
          onMouseLeave={() => setHovered(null)}
        >
          <div className="flex h-[38px] items-center gap-2 border-b border-ink-border-soft px-3">
            <Search size={13} strokeWidth={2} className="shrink-0 text-ink-fg-3" />
            <input
              type="text"
              data-autofocus
              value={filter}
              onChange={(e) => {
                setFilter(e.target.value)
                setHovered(null)
              }}
              onKeyDown={(e) => {
                onMenuKeyDown(e)
                if (e.key !== 'Enter' || e.nativeEvent.isComposing) return
                // 按钮之外的回车会提交输入框所在的 form。
                e.preventDefault()
                const first = rows[0]
                if (!searching || !first) return
                controls.onModelChange(first.ref)
                closeMenu()
              }}
              placeholder={t('chat.composer.modelFilter')}
              aria-label={t('chat.composer.modelFilter')}
              className="h-full min-w-0 flex-1 bg-transparent text-aux text-ink-fg outline-none placeholder:text-ink-fg-3"
            />
          </div>
          <div className="flex" style={{ height: modelListHeight(vendors, headings) }}>
            {showRail && (
              <div
                role="tablist"
                aria-orientation="vertical"
                aria-label={t('chat.composer.modelVendors')}
                onKeyDown={onRailKeyDown}
                onMouseEnter={() => setHovered(null)}
                className="scrollbar-none flex w-10 shrink-0 flex-col items-center gap-0.5 overflow-y-auto border-r border-ink-border-soft py-1"
              >
                {vendors.map((v) => {
                  const first = v.groups[0]!.options[0]!
                  const name = v.name ?? groupLabel(first.providerId, first.providerLabel)
                  const selected = v === vendor
                  return (
                    <HoverTip key={v.key} asChild text={name} side="left">
                      <button
                        type="button"
                        role="tab"
                        aria-label={name}
                        aria-selected={selected}
                        tabIndex={selected ? 0 : -1}
                        onClick={() => setBrowsed(v.key)}
                        className={cn(
                          'grid size-[30px] shrink-0 place-items-center rounded-[var(--r-tag)] transition-colors duration-fast',
                          selected
                            ? 'bg-ink-fg/[0.07] text-ink-fg'
                            : 'text-ink-fg-2 hover:bg-ink-fg/[0.05]'
                        )}
                      >
                        <ProviderBrandIcon
                          catalogProviderId={first.catalogMeta?.catalogProviderId}
                          providerId={first.providerId}
                          protocol={first.protocol}
                          className="size-4"
                        />
                      </button>
                    </HoverTip>
                  )
                })}
              </div>
            )}
            <div
              // 换厂商时换一份列表，滚动位置从头开始。
              key={searching ? 'search' : vendor.key}
              role="menu"
              aria-label={label}
              onKeyDown={onListKeyDown}
              className="scrollbar-thin min-w-0 flex-1 overflow-y-auto p-1"
            >
              {searching
                ? found.map(row)
                : vendor.groups.map((group) => (
                    <div key={group.providerId} role="group">
                      {headings && (
                        <div
                          // 光标从模型行挪到标题上时，卡若不清就变成「悬在标题上却显示着上一个
                          // 模型的详情」。
                          onMouseEnter={() => setHovered(null)}
                          className="flex h-7 items-center gap-1.5 px-2 text-aux text-ink-fg-3"
                        >
                          <ProviderBrandIcon
                            catalogProviderId={groupCatalogProviderId(
                              providers.find((p) => p.providerId === group.providerId) ?? group
                            )}
                            providerId={group.providerId}
                            protocol={group.options[0]?.protocol}
                            className="size-3"
                          />
                          <span className="min-w-0 flex-1 truncate">
                            {groupLabel(group.providerId, group.providerLabel)}
                          </span>
                          {router && (
                            <HoverTip
                              asChild
                              text={t('chat.composer.modelProviderSettings', {
                                name: groupLabel(group.providerId, group.providerLabel)
                              })}
                            >
                              <button
                                type="button"
                                aria-label={t('chat.composer.modelProviderSettings', {
                                  name: groupLabel(group.providerId, group.providerLabel)
                                })}
                                onClick={() => openProviderSettings(group.providerId)}
                                className="grid size-5 shrink-0 place-items-center rounded-[var(--r-tag)] text-ink-fg-3 transition-colors duration-fast hover:bg-ink-4 hover:text-ink-fg"
                              >
                                <Settings2 size={12} strokeWidth={2} />
                              </button>
                            </HoverTip>
                          )}
                        </div>
                      )}
                      {group.options.map(row)}
                    </div>
                  ))}
              {rows.length === 0 && (
                <p className="flex h-9 items-center px-2 text-aux text-ink-fg-3">
                  {t('chat.composer.modelFilterEmpty')}
                </p>
              )}
            </div>
          </div>
          {controls.effort && <EffortRow control={controls.effort} />}
        </div>
      )}
      {/* 目录未命中 → catalogMeta 为 null → 整张卡不挂（静默降级，不摆一张空卡）。 */}
      {open && hovered && hoveredOption?.catalogMeta && (
        <ModelDetailCard
          meta={hoveredOption.catalogMeta}
          providerId={hoveredOption.providerId}
          protocol={hoveredOption.protocol}
          anchor={hovered.anchor}
        />
      )}
    </div>
  )
}
