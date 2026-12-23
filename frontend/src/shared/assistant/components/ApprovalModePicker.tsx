// 07-16 approval-mode switcher — composer chip for the OWNER-GLOBAL chat approval mode
// (Manual / Bypass Permissions, Claude Code permission-mode 参照).
// 08-05 WP-11 — 'acceptEdits' 已退役：三档 → 二档，Manual 档下弹不弹卡由 per-tool 审批档决定
// （设置 → AI → 工具审批档；原 acceptEdits 集合降级为那里的「编辑放行」一键预设）。菜单底部
// 加了指向该设置区的入口行。
//
// One shared component, two visual variants (双 composer 落点):
//   - 'icon' — 7×7 icon button, ThreadComposer's toolbar row (ComposerModelPicker 同款尺寸；弹层
//     左缘对齐触发器)
//   - 'chip' — rounded-full icon+label chip, AgentComposer's action row (AgentModelPicker 同款)
// The remote web renders the same component (shared tree, zero fork).
//
// State lives in useGlobalApprovalMode (backend agent_config.db via serve-api — global, persists
// across restarts, shared by desktop + remote web). 🔴 codex r1 P1-1/P1-2 semantics:
//   - mode===null (server truth unknown: read failed / not yet fetched / indeterminate PUT) →
//     the trigger renders an explicit WARNING state (--c-warn + ShieldQuestion), never "Manual".
//     The store retries + re-GETs on window focus; picking an item still works (an explicit PUT
//     resolves the unknown).
//   - selection is PESSIMISTIC: the chip keeps the confirmed mode until the PUT returns the
//     server-canonical value; while saving the menu is disabled (serialized mutations) and the
//     pending item shows 「切换中…」. Success closes the menu + toasts 「数秒内生效」 (gateway
//     hot-read TTL); failure keeps the menu open + toasts, and the store re-GETs to converge.
// Switching TO bypass always shows an inline warning confirm step in the menu (owner 拍板:
// 切换时一次警示确认), and an active bypass keeps the trigger in the persistent warning color
// (--c-fail) so 完全授权 is never ambient.
//
// 主题 v3 token 纪律: 弹层 glass-pop + rounded-[var(--r-ctl)]，active 态中性灰，危险态 --c-fail,
// 未知态 --c-warn; 动效 = 触发器 duration-fast transition + active:scale，弹层 useExitAnimation
// 出入场（08-05 WP-03，与 MentionPopover 同配方；reduced-motion 下直切，无 spring/bounce）。

import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { useRouter } from '@tanstack/react-router'
import { ChevronDown, Settings2, Shield, ShieldAlert, ShieldQuestion } from 'lucide-react'

import { cn } from '@shared/lib/cn'
import { DUR } from '@shared/lib/gsap'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { useExitAnimation } from '@shared/hooks/useExitAnimation'
import { useMenuKeyboard } from '@shared/hooks/useMenuKeyboard'
import { toastError, toastSuccess } from '@shared/state/toast'
import { useGlobalApprovalMode, type GlobalApprovalMode } from '@shared/lib/globalApprovalMode'

const ICON_BTN =
  'grid h-7 w-7 place-items-center rounded-md transition-[color,background-color,transform] duration-fast'

const MODES: readonly GlobalApprovalMode[] = ['manual', 'bypass'] as const

function ModeIcon({
  mode,
  size = 13
}: {
  mode: GlobalApprovalMode | null
  size?: number
}): React.JSX.Element {
  if (mode === null) return <ShieldQuestion size={size} strokeWidth={2} className="shrink-0" />
  if (mode === 'bypass') return <ShieldAlert size={size} strokeWidth={2} className="shrink-0" />
  return <Shield size={size} strokeWidth={2} className="shrink-0" />
}

export function ApprovalModePicker({ variant }: { variant: 'icon' | 'chip' }): React.JSX.Element {
  const { t } = useTranslation()
  const metaCls = useCjkMonoSwap('text-meta')
  const microCls = useCjkMonoSwap('text-micro')
  const { mode, saving, setMode } = useGlobalApprovalMode()
  // WP-11 — settings deep-link (per-tool 审批档). `useRouter({ warn: false })` 抄
  // ComposerToolsMenu：无 router 场地（隔离测试/无路由宿主）不渲染该行，不炸。
  const router = useRouter({ warn: false })
  const [open, setOpen] = useState(false)
  // Switching TO bypass swaps the menu content for a warning confirm step (never applies直接).
  const [confirmingBypass, setConfirmingBypass] = useState(false)
  // The item a pessimistic PUT is confirming right now (renders 「切换中…」 on that row).
  const [pendingMode, setPendingMode] = useState<GlobalApprovalMode | null>(null)
  const ref = useRef<HTMLDivElement>(null)
  // 出入场（WP-03）：配方抄同一条工具条上的 MentionPopover（bottom-full 向上展开、无 backdrop、
  // 进场 DUR.fast）。🔴 唯一偏离：transformOrigin 跟着**锚定方式**走（origin 的职责是「从触发器
  // 那点长出来」，照抄会让弹层从别处展开）——icon 面 left-0 → 'bottom left'；chip 面居中 →
  // 'bottom center'。两种锚定的算式见下方 role="menu" 处。
  const { shouldRender, scopeRef: menuRef } = useExitAnimation<HTMLDivElement>(open, {
    backdrop: false,
    from: {
      autoAlpha: 0,
      y: 4,
      scale: 0.98,
      transformOrigin: 'bottom left'
    },
    enterDuration: DUR.fast
  })
  const triggerRef = useRef<HTMLButtonElement>(null)
  const onMenuKeyDown = useMenuKeyboard({
    open,
    menuRef,
    triggerRef,
    focusKey: confirmingBypass ? 'confirm' : 'modes'
  })

  // 🔴 confirm 步骤的复位放在**开**的那一侧（`toggleMenu`），不在关的那一侧 —— 与
  // ComposerPlusMenu 的 view 复位同一条理由（WP-03 check 补）：接了退场动画之后，关闭时把
  // confirmingBypass 拨回 false，会让确认面板在淡出的 120ms 里当场变回三行模式列表，而列表
  // **更高**，弹层于是边淡出边长高。契约「重开不得停在陈旧的确认步骤」由开的一侧守住，且守得
  // 更严：本组件唯一的打开入口就是触发器，必经 toggleMenu。
  const closeMenu = (): void => {
    setOpen(false)
  }
  const toggleMenu = (): void => {
    setConfirmingBypass(false)
    setOpen((v) => !v)
  }

  useEffect(() => {
    if (!open) return undefined
    const onDoc = (e: MouseEvent): void => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setOpen(false)
    }
    document.addEventListener('mousedown', onDoc)
    document.addEventListener('keydown', onKey)
    return (): void => {
      document.removeEventListener('mousedown', onDoc)
      document.removeEventListener('keydown', onKey)
    }
  }, [open])

  // PESSIMISTIC apply (codex r1 P1-2): keep the menu open + the confirmed mode displayed until
  // the server confirms; only then close + toast (数秒内生效 — the gateway hot-read TTL).
  const apply = async (next: GlobalApprovalMode): Promise<void> => {
    if (saving) return
    setPendingMode(next)
    const ok = await setMode(next)
    setPendingMode(null)
    if (ok) {
      closeMenu()
      toastSuccess(
        t('chat.approvalMode.saved', { mode: t(`chat.approvalMode.${next}.title`) }),
        t('chat.approvalMode.savedDetail')
      )
    } else {
      toastError(t('chat.approvalMode.saveFailed'))
    }
  }

  const onPick = (next: GlobalApprovalMode): void => {
    if (saving) return
    if (next === 'bypass' && mode !== 'bypass') {
      setConfirmingBypass(true)
      return
    }
    void apply(next)
  }

  const isBypass = mode === 'bypass'
  const isUnknown = mode === null
  const label = t('chat.approvalMode.label')
  const activeTitle = isUnknown
    ? t('chat.approvalMode.unknown.title')
    : t(`chat.approvalMode.${mode}.title`)

  const trigger =
    variant === 'icon' ? (
      <button
        ref={triggerRef}
        type="button"
        data-composer-picker="approval"
        onClick={toggleMenu}
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-busy={saving || undefined}
        className={cn(
          ICON_BTN,
          isBypass
            ? 'bg-[rgb(var(--c-fail)/0.12)] text-[rgb(var(--c-fail))] active:scale-[0.96]'
            : isUnknown
              ? 'bg-[rgb(var(--c-warn)/0.15)] text-[rgb(var(--c-warn))] active:scale-[0.96]'
              : open
                ? 'bg-coral/10 text-coral active:scale-[0.96]'
                : 'text-ink-fg-2 hover:bg-ink-4 hover:text-ink-fg active:scale-[0.96]',
          saving && 'opacity-70'
        )}
      >
        <ModeIcon mode={mode} />
      </button>
    ) : (
      <button
        ref={triggerRef}
        type="button"
        data-composer-picker="approval"
        onClick={toggleMenu}
        aria-label={label}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-busy={saving || undefined}
        className={cn(
          'flex h-7 min-w-0 items-center gap-1.5 rounded-[var(--r-ctl)] px-1.5 text-aux transition-colors duration-fast',
          open ? 'bg-ink-4' : 'hover:bg-ink-4',
          isBypass
            ? 'text-fail'
            : isUnknown
              ? 'text-warn'
              : open
                ? 'text-ink-fg'
                : 'text-ink-fg-2 hover:text-ink-fg',
          saving && 'opacity-70'
        )}
      >
        <ModeIcon mode={mode} size={14} />
        {/* 窄档只留图标（完全授权 / 状态未知的警示色在图标上）。档位由 AgentComposer 的工具条行
            写在 group/composer 上，见那里的阈值常量。 */}
        <span className="max-w-[104px] truncate group-data-[narrow]/composer:hidden">
          {activeTitle}
        </span>
        <ChevronDown
          size={13}
          strokeWidth={2}
          className="shrink-0 opacity-60 group-data-[narrow]/composer:hidden"
        />
      </button>
    )

  return (
    <div className="relative shrink-0 group-data-[narrow]/composer:static" ref={ref}>
      <HoverTip text={`${label} · ${activeTitle}`} side="top">
        {trigger}
      </HoverTip>
      {shouldRender && (
        <div
          ref={menuRef}
          role="menu"
          aria-label={label}
          onKeyDown={onMenuKeyDown}
          // 左缘对齐触发器；窄档的包裹层是 static，改锚工具条整行的左缘，弹层不会伸出去。
          // 阴影走 `.glass-pop` 自带的 --pop-shadow（authored 规则排在 utilities 之后，同特异度
          // 源码序胜 —— 再挂 `shadow-[…]` 是死类）。
          className={cn(
            'absolute bottom-full left-0 z-50 mb-1.5 w-[248px]',
            'rounded-[var(--r-ctl)] py-1',
            'glass-pop'
          )}
        >
          {confirmingBypass ? (
            <div className="px-3 py-2">
              <div className="flex items-center gap-1.5 text-aux font-medium text-[rgb(var(--c-fail))]">
                <ShieldAlert size={13} strokeWidth={2} className="shrink-0" />
                {t('chat.approvalMode.bypassConfirmTitle')}
              </div>
              <p className="mt-1.5 text-aux leading-relaxed text-ink-fg-2">
                {t('chat.approvalMode.bypassConfirmBody')}
              </p>
              <div className="mt-2 flex justify-end gap-1.5">
                <button
                  type="button"
                  data-autofocus
                  disabled={saving}
                  onClick={closeMenu}
                  className="rounded-[var(--r-ctl)] px-2 py-1 text-aux text-ink-fg-2 transition-colors duration-fast hover:bg-ink-4 hover:text-ink-fg disabled:pointer-events-none disabled:opacity-50"
                >
                  {t('chat.approvalMode.cancel')}
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void apply('bypass')}
                  className={cn(
                    'rounded-[var(--r-ctl)] bg-[rgb(var(--c-fail)/0.15)] px-2 py-1 font-medium text-[rgb(var(--c-fail))] transition-colors duration-fast hover:bg-[rgb(var(--c-fail)/0.25)] disabled:pointer-events-none disabled:opacity-50',
                    metaCls
                  )}
                >
                  {saving && pendingMode === 'bypass'
                    ? t('chat.approvalMode.switching')
                    : t('chat.approvalMode.confirm')}
                </button>
              </div>
            </div>
          ) : (
            <>
              {isUnknown && (
                <p className="px-3 pb-1 pt-1.5 text-aux leading-snug text-[rgb(var(--c-warn))]">
                  {t('chat.approvalMode.unknownHint')}
                </p>
              )}
              {MODES.map((m) => {
                const active = m === mode
                const danger = m === 'bypass'
                const isPending = saving && pendingMode === m
                return (
                  <button
                    key={m}
                    type="button"
                    role="menuitemradio"
                    aria-checked={active}
                    disabled={saving}
                    onClick={() => onPick(m)}
                    className={cn(
                      'flex w-full items-start gap-2 px-3 py-1.5 text-left transition-colors duration-fast',
                      'disabled:pointer-events-none',
                      saving && !isPending && 'opacity-50',
                      active
                        ? danger
                          ? 'bg-[rgb(var(--c-fail)/0.12)] text-[rgb(var(--c-fail))]'
                          : 'bg-ink-fg/[0.07] text-ink-fg'
                        : danger
                          ? 'text-[rgb(var(--c-fail))] hover:bg-[rgb(var(--c-fail)/0.08)]'
                          : 'text-ink-fg-1 hover:bg-ink-4 hover:text-ink-fg'
                    )}
                  >
                    <span className="mt-0.5">
                      <ModeIcon mode={m} />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className={cn('block font-medium', metaCls)}>
                        {t(`chat.approvalMode.${m}.title`)}
                      </span>
                      <span
                        className={cn(
                          'block leading-snug',
                          microCls,
                          active ? 'opacity-80' : 'text-ink-fg-3'
                        )}
                      >
                        {isPending
                          ? t('chat.approvalMode.switching')
                          : t(`chat.approvalMode.${m}.desc`)}
                      </span>
                    </span>
                    <span
                      className={cn(
                        'mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full',
                        active
                          ? danger
                            ? 'bg-[rgb(var(--c-fail))]'
                            : 'bg-ink-fg'
                          : 'bg-ink-fg-3/40'
                      )}
                    />
                  </button>
                )
              })}
              {/* WP-11 — Manual 档的弹不弹卡由 per-tool 审批档决定：菜单底部给一条深链
                  （acceptEdits 三档退役后，「中间态」住进了档位数据）。
                  🔴 08-06 — 落点直达 Connectors 配置台的**内置工具**面：档位的唯一可写面已
                  搬过去，设置页那个区只剩一张指路卡；走老路等于让用户多点一次才到得了真正
                  能改的地方（与本批「同一份数据只有一个可写面」的立意自相矛盾）。 */}
              {router && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    closeMenu()
                    void router.navigate({
                      to: '/settings',
                      search: { tab: 'connectors', section: 'tools' }
                    })
                  }}
                  className="mt-1 flex w-full items-center gap-2 border-t border-ink-border-soft px-3 py-1.5 text-left text-aux text-ink-fg-2 transition-colors duration-fast hover:bg-ink-4 hover:text-ink-fg"
                >
                  <Settings2 size={12} strokeWidth={2} className="shrink-0" />
                  {t('chat.approvalMode.settingsLink')}
                </button>
              )}
            </>
          )}
        </div>
      )}
    </div>
  )
}
