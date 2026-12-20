// 示意桌面：一条菜单栏、一块留白、四个表面按真实尺寸摆在上面。
// 不画别家的图标和壁纸；桌面只用产品的底色，菜单栏用同一套灰阶。
// 摆放：托盘弹窗从菜单栏右侧的托盘图标下面展开（368 × 468）；系统通知在右上角；
// 迷你窗贴左下角；全局快捷键的按键提示在右下角，点一下就像按了快捷键。

import { useEffect, useRef } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Focus, ScreenShare } from 'lucide-react'

import { cn } from '@shared/lib/cn'

import { useLabMotion } from '../../lab'
import { TrayGlyph } from '../../parts/TrayGlyph'
import { CountSwap } from '../rhythm/exports'
import type { DecisionDeckStore } from '../deck/api'
import { NotificationBanner } from './Banner'
import type { AmbientView } from './hooks'
import type { AmbientHub } from './hub'
import { MiniWindow } from './MiniWindow'
import { QuickAddPanel } from './QuickAdd'
import { TrayPopup } from './TrayPopup'
import { DESKTOP, HOTKEYS, Kbd } from './ui'

// ── 托盘图标（菜单栏里） ──────────────────────────────────────────────────

function TrayItem({
  view,
  open,
  onClick
}: {
  view: AmbientView
  open: boolean
  onClick(): void
}): React.JSX.Element {
  const m = useLabMotion()
  const { trayState: state, trayBadge: badge } = view
  const dnd = view.hub.presence === 'dnd'
  const flash = view.hub.trayFlash
  const firstFlash = useRef(flash)
  // 托盘亮起时播一次不打扰的提示：一圈很淡的光晕扩散开，只播一次，不循环
  const pulse = !m.reduced && flash !== firstFlash.current

  return (
    <button
      type="button"
      onClick={onClick}
      aria-label="托盘图标"
      aria-expanded={open}
      data-tray-item=""
      data-tray-state={state}
      data-tray-dnd={dnd ? 'true' : 'false'}
      className={cn(
        'relative flex h-[22px] items-center gap-1 rounded-[6px] px-1.5 text-ink-fg transition-colors',
        open ? 'bg-ink-fg/[0.16]' : 'hover:bg-ink-fg/[0.08]'
      )}
    >
      <span className="relative grid h-[18px] w-[18px] place-items-center">
        {pulse ? (
          <motion.span
            key={flash}
            aria-hidden
            className="absolute inset-0 rounded-full bg-coral/40"
            initial={{ opacity: 0.55, scale: 0.7 }}
            animate={{ opacity: 0, scale: 2.1 }}
            transition={m.tween(900, { ease: 'out' })}
          />
        ) : null}
        {/* 状态换了：新旧两版交叉淡化，头部不动，只有角标换 */}
        <AnimatePresence mode="popLayout" initial={false}>
          <motion.span
            key={`${state}-${dnd}`}
            className="absolute inset-0 grid place-items-center"
            initial={{ opacity: 0, scale: m.reduced ? 1 : 0.9 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: m.reduced ? 1 : 0.9 }}
            transition={m.reduced ? m.fade : { ...m.spring('swap'), opacity: m.tween('morph') }}
          >
            <TrayGlyph state={state} size={18} dnd={dnd} />
          </motion.span>
        </AnimatePresence>
      </span>
      <AnimatePresence initial={false}>
        {badge > 0 ? (
          <motion.span
            key="badge"
            className="grid h-4 min-w-4 place-items-center rounded-full bg-coral px-1 text-[10px] font-semibold leading-none text-white"
            initial={{ opacity: 0, scale: m.reduced ? 1 : 0.6 }}
            animate={{ opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: m.reduced ? 1 : 0.6 }}
            transition={m.reduced ? m.fade : m.spring('swap')}
            data-tray-badge={badge}
          >
            <CountSwap value={badge} />
          </motion.span>
        ) : null}
      </AnimatePresence>
    </button>
  )
}

// ── 菜单栏 ────────────────────────────────────────────────────────────────

function MenuBar({
  view,
  open,
  onTray
}: {
  view: AmbientView
  open: boolean
  onTray(): void
}): React.JSX.Element {
  const presence = view.hub.presence
  return (
    <div
      className="absolute inset-x-0 top-0 z-10 flex items-center justify-between border-b border-ink-border/40 bg-ink-2/80 px-3 text-[11.5px] text-ink-fg-2 backdrop-blur"
      style={{ height: DESKTOP.bar }}
      data-menubar=""
    >
      <div className="flex items-center gap-4">
        <span className="font-medium text-ink-fg">访达</span>
        <span>文件</span>
        <span>显示</span>
        <span>窗口</span>
      </div>
      <div className="flex items-center gap-1.5">
        {presence === 'sharing' ? (
          <span className="flex items-center gap-1 text-fail" data-presence-icon="sharing">
            <ScreenShare size={13} aria-hidden />
          </span>
        ) : presence === 'focus' ? (
          <span className="text-ink-fg-2" data-presence-icon="focus">
            <Focus size={13} aria-hidden />
          </span>
        ) : null}
        <TrayItem view={view} open={open} onClick={onTray} />
        <span className="w-[82px] pl-1.5 text-right tabular-nums">周四 09:41</span>
      </div>
    </div>
  )
}

// ── 快捷键提示 ────────────────────────────────────────────────────────────

function HotkeyChip({
  keys,
  label,
  active,
  onPress
}: {
  keys: readonly string[]
  label: string
  active: boolean
  onPress(): void
}): React.JSX.Element {
  const m = useLabMotion()
  return (
    <motion.button
      type="button"
      onClick={onPress}
      whileTap={m.reduced ? undefined : { scale: m.tokens.press.scale }}
      transition={m.spring('press')}
      data-hotkey={label}
      aria-pressed={active}
      className={cn(
        'flex items-center gap-2 rounded-[var(--r-ctl)] border px-2 py-1.5 text-micro transition-colors',
        active
          ? 'border-[rgb(var(--c-accent)/0.5)] bg-ink-fg/[0.08] text-ink-fg'
          : 'border-ink-border/50 bg-ink-1/70 text-ink-fg-2 hover:bg-ink-fg/[0.06]'
      )}
    >
      <span className="flex items-center gap-0.5">
        {keys.map((k) => (
          <Kbd key={k}>{k}</Kbd>
        ))}
      </span>
      {label}
    </motion.button>
  )
}

// ── 背景里的其他应用（示意「App 不在前台」） ────────────────────────────────

function OtherApp(): React.JSX.Element {
  return (
    <div
      aria-hidden
      className="absolute left-[56px] top-[78px] h-[300px] w-[250px] rounded-[10px] border border-ink-border/30 bg-ink-fg/[0.025]"
    >
      <div className="flex items-center gap-1.5 px-3 py-2.5">
        {[0, 1, 2].map((i) => (
          <span key={i} className="h-2 w-2 rounded-full bg-ink-fg/[0.1]" />
        ))}
      </div>
      <div className="space-y-2 px-4 pt-3">
        {[88, 64, 76, 40].map((w, i) => (
          <div key={i} className="h-2 rounded-full bg-ink-fg/[0.05]" style={{ width: `${w}%` }} />
        ))}
      </div>
      <p className="absolute inset-x-0 bottom-3 text-center text-micro text-ink-fg-3/80">
        前台是别的应用
      </p>
    </div>
  )
}

// ── 桌面 ──────────────────────────────────────────────────────────────────

export interface DesktopProps {
  hub: AmbientHub
  deck: DecisionDeckStore
  view: AmbientView
}

export function Desktop({ hub, deck, view }: DesktopProps): React.JSX.Element {
  const { popupOpen, quickOpen, banner } = view.hub
  const bannerCard = banner ? view.queue.find((e) => e.card.id === banner.cardId)?.card : undefined

  // 点桌面空白处收回弹窗和输入条；Esc 也行
  const rootRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    if (!popupOpen && !quickOpen) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      if (quickOpen) hub.closeQuick()
      else hub.closePopup()
    }
    const doc = rootRef.current?.ownerDocument ?? document
    doc.addEventListener('keydown', onKey)
    return () => doc.removeEventListener('keydown', onKey)
  }, [popupOpen, quickOpen, hub])

  return (
    <div
      ref={rootRef}
      className="relative overflow-hidden rounded-[var(--r-card)] border border-ink-border/60 bg-ink-0"
      style={{
        width: DESKTOP.width,
        height: DESKTOP.height,
        backgroundImage:
          'radial-gradient(120% 80% at 18% 8%, rgb(var(--ink-fg) / 0.035), transparent 60%)'
      }}
      onPointerDown={(e) => {
        if (e.target === e.currentTarget) {
          if (quickOpen) hub.closeQuick()
          else if (popupOpen) hub.closePopup()
        }
      }}
      data-desktop=""
    >
      <OtherApp />
      <MenuBar view={view} open={popupOpen} onTray={hub.togglePopup} />

      <MiniWindow deck={deck} view={view} loop={!popupOpen} />

      <AnimatePresence>
        {popupOpen ? (
          <TrayPopup key="popup" hub={hub} deck={deck} view={view} loop />
        ) : null}
      </AnimatePresence>

      <AnimatePresence>
        {quickOpen ? (
          <QuickAddPanel key="quick" onSubmit={(t) => hub.startTask(t)} onClose={hub.closeQuick} />
        ) : null}
      </AnimatePresence>

      <AnimatePresence>
        {banner && bannerCard ? (
          <NotificationBanner
            key={banner.id}
            model={banner}
            card={bannerCard}
            onAct={hub.bannerAct}
            onDismiss={hub.dismissBanner}
          />
        ) : null}
      </AnimatePresence>

      {/* 全局快捷键：右下角两个按键提示，点一下等于按了 */}
      <div className="absolute bottom-3 right-3 z-10 flex flex-col items-end gap-1.5">
        <p className="text-micro text-ink-fg-3">全局快捷键，点一下试试</p>
        <HotkeyChip
          keys={HOTKEYS.quick}
          label="呼出快速添加"
          active={quickOpen}
          onPress={() => (quickOpen ? hub.closeQuick() : hub.openQuick())}
        />
        <HotkeyChip
          keys={HOTKEYS.needs}
          label="呼出「需要我」"
          active={popupOpen}
          onPress={hub.togglePopup}
        />
      </div>
    </div>
  )
}
