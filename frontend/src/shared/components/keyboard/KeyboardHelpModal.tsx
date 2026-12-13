// Sprint 7 D2 — `?` keyboard shortcut help modal.
//
// Reads SHORTCUTS from `@shared/keymap` (single SSoT per DESIGN.md §9.5).
// Rendered via React Portal to document.body so it stays above the
// titlebar / AI panel / batch action bar.
//
// A11y: aria-modal=true, labelled by the heading. Esc closes; clicking
// the backdrop closes. Tab cycles within the modal via the same
// querySelectorAll focus-trap pattern as ResyncConfirmDialog.

import { useCallback, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { Keyboard, X } from 'lucide-react'

import { Kbd } from '@shared/components/ui/Kbd'
import { OverlayScrim } from '@shared/components/ui/OverlayScrim'
import { useExitAnimation } from '@shared/hooks/useExitAnimation'
import { useFocusTrap } from '@shared/hooks/useFocusTrap'
import { liveShortcutScopes } from '@shared/hooks/useKeymapShortcut'
import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { cn } from '@shared/lib/cn'
import { formatShortcut } from '@shared/lib/formatShortcut'
import { calendarUiEnabled, detectUiPlatform } from '@shared/lib/mailBackend'
import { SCOPE_ORDER, type ShortcutDef, type ShortcutScope, groupByScope } from '@shared/keymap'
import { closeKeyboardHelp, useKeyboardHelp } from '@shared/state/keyboard-help'

function ShortcutRow({ def }: { def: ShortcutDef }): React.ReactElement {
  const { t } = useTranslation()
  return (
    <li className="flex items-center justify-between py-1.5 px-2 rounded hover:bg-ink-3">
      <span className="text-aux text-ink-fg-1">{t(def.labelKey)}</span>
      <Kbd
        keys={def.display}
        className={cn(
          'text-meta font-mono tabular-nums px-2 py-0.5 rounded',
          'bg-ink-3 border border-ink-border text-ink-fg'
        )}
      />
    </li>
  )
}

function ScopeSection({
  scope,
  bindings
}: {
  scope: ShortcutScope
  bindings: ShortcutDef[]
}): React.ReactElement {
  const { t } = useTranslation()
  const headingClass = useCjkMonoSwap('text-micro font-mono uppercase tracking-[0.08em]')
  return (
    <section className="space-y-1">
      <h3
        // Sprint 9 D4.2 (Sprint 7 review LOW #5) — tabIndex={0} so VoiceOver
        // can rotor-browse the scope headings + Tab focus lands on them.
        // Without this, NVDA/VoiceOver users can hear the heading via
        // navigation but can't anchor focus on it.
        tabIndex={0}
        className={cn(
          headingClass,
          'text-ink-fg-2 px-2 pt-2 focus:outline-none focus:ring-1 focus:ring-coral/70 rounded'
        )}
      >
        {t(`shortcutHelp.scope.${scope}`)}
      </h3>
      <ul className="space-y-px">
        {bindings.map((b) => (
          <ShortcutRow key={b.id} def={b} />
        ))}
      </ul>
    </section>
  )
}

/** 当前页面有快捷键在场的作用域排最前，其次全局，再是其余。 */
function orderedScopes(): ShortcutScope[] {
  const live = liveShortcutScopes()
  const rank = (scope: ShortcutScope): number => (live.has(scope) ? 0 : scope === 'global' ? 1 : 2)
  return (
    SCOPE_ORDER
      // Windows 日历整体出范围（2026-08-13 拍板）→ 帮助面板不列日历快捷键
      // （其注册在 CalendarLayout, win 上本就不可达, 列出来只会误导）。
      .filter((scope) => scope !== 'calendar' || calendarUiEnabled(detectUiPlatform()))
      .sort((a, b) => rank(a) - rank(b))
  )
}

/** 筛选框和清单。单独成组件，弹窗每次打开都从空筛选开始。 */
function ShortcutList(): React.ReactElement {
  const { t } = useTranslation()
  const [query, setQuery] = useState('')
  // 打开那一刻定序：面板开着的时候清单不该自己换位置。
  const [scopes] = useState(orderedScopes)

  const q = query.trim().toLowerCase()
  const grouped = groupByScope()
  const sections = scopes
    .map((scope) => ({
      scope,
      bindings: grouped[scope].filter(
        (def) =>
          def.wired &&
          [t(def.labelKey), t(`shortcutHelp.scope.${scope}`), formatShortcut(def.display)].some(
            (text) => text.toLowerCase().includes(q)
          )
      )
    }))
    .filter((section) => section.bindings.length > 0)

  return (
    <>
      <div className="px-3 pt-3">
        <input
          type="text"
          data-autofocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder={t('shortcutHelp.filterPlaceholder')}
          aria-label={t('shortcutHelp.filterPlaceholder')}
          className={cn(
            'w-full rounded-md border border-ink-border-soft bg-ink-1 px-2.5 py-1.5 text-aux text-ink-fg',
            'placeholder:text-ink-fg-3 outline-none focus:border-coral'
          )}
        />
      </div>
      <div className="flex-1 overflow-y-auto scrollbar-thin px-3 py-2 space-y-3">
        {sections.map(({ scope, bindings }) => (
          <ScopeSection key={scope} scope={scope} bindings={bindings} />
        ))}
        {sections.length === 0 && (
          <p role="status" className="px-2 py-6 text-center text-aux text-ink-fg-2">
            {t('shortcutHelp.noMatch')}
          </p>
        )}
      </div>
    </>
  )
}

export function KeyboardHelpModal(): React.ReactElement | null {
  const { t } = useTranslation()
  const open = useKeyboardHelp((s) => s.open)
  // GSAP scope = 外层 backdrop。它同时充当 focus fallback target（Sprint 8
  // §2.2）：当 modal 无 focusable 后代时，焦点落在这里以保活 onKeyDown。
  // useExitAnimation 推迟卸载到退场动画播完（backdrop 淡入 + 卡片位移缩放）。
  const { shouldRender, scopeRef } = useExitAnimation<HTMLDivElement>(open, {
    card: '[data-anim-card]'
  })
  // Sprint 9 D4.1 — focus-trap hook centralises the querySelectorAll
  // boundary handling. dialogRef goes on the inner panel.
  const { dialogRef, handleTab } = useFocusTrap({ open, fallbackRef: scopeRef })

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      // 输入法组字时的 Esc 是取消候选，不关面板。
      if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
        e.preventDefault()
        e.stopPropagation()
        closeKeyboardHelp()
        return
      }
      handleTab(e)
    },
    [handleTab]
  )

  if (!shouldRender) return null

  return createPortal(
    <OverlayScrim
      ref={scopeRef}
      role="dialog"
      aria-modal="true"
      aria-labelledby="kbd-help-title"
      tabIndex={-1}
      className="z-50 flex items-center justify-center bg-black/40 focus:outline-none"
      dismiss="free"
      onDismiss={closeKeyboardHelp}
      onKeyDown={handleKeyDown}
    >
      <div
        ref={dialogRef}
        data-anim-card
        className={cn(
          'w-[520px] max-h-[80vh] rounded-lg bg-ink-2 border border-ink-border',
          'shadow-[0_8px_24px_rgba(0,0,0,0.35)] flex flex-col'
        )}
      >
        <header className="flex items-center justify-between px-4 py-3 border-b border-ink-border-soft">
          <h2
            id="kbd-help-title"
            className="text-lead text-ink-fg font-semibold flex items-center gap-2"
          >
            <Keyboard size={16} strokeWidth={1.75} className="text-coral" />
            {t('shortcutHelp.title')}
          </h2>
          <button
            type="button"
            onClick={closeKeyboardHelp}
            aria-label={t('shortcutHelp.close')}
            className={cn(
              'p-1.5 rounded text-ink-fg-2 hover:text-ink-fg hover:bg-ink-3',
              'transition-colors duration-fast',
              'focus:outline-none focus:ring-2 focus:ring-coral/60'
            )}
          >
            <X size={14} strokeWidth={2} />
          </button>
        </header>
        <ShortcutList />
        <footer className="px-4 py-2 border-t border-ink-border-soft text-meta text-ink-fg-3">
          {t('shortcutHelp.footer')}
        </footer>
      </div>
    </OverlayScrim>,
    document.body
  )
}
