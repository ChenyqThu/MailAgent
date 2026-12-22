// ⌘K 面板：统一搜索的浮层容器。内容和 /search 标签页是同一个组件。

import { useCallback, useLayoutEffect } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'

import { SearchSurface } from '@shared/components/search/SearchSurface'
import { useExitAnimation } from '@shared/hooks/useExitAnimation'
import { useFocusTrap } from '@shared/hooks/useFocusTrap'
import { closeCommandPalette, useCommandPalette } from '@shared/state/command-palette'
import { pinPaletteSearch, usePaletteSearch } from '@shared/state/search-session'
import { openSearchTab } from '@shared/state/tab-workspace-bridge'

function pin(): void {
  pinPaletteSearch()
  closeCommandPalette()
  openSearchTab()
}

/** 先关面板再执行：命令常常会打开弹窗或换页，焦点要交给它们。 */
function leaveForCommand(): void {
  usePaletteSearch.getState().dropQuery()
  closeCommandPalette()
}

export function CommandPalette(): React.ReactElement | null {
  const { t } = useTranslation()
  const open = useCommandPalette((s) => s.open)
  const { dialogRef, handleTab } = useFocusTrap({ open })
  const { shouldRender, scopeRef } = useExitAnimation<HTMLDivElement>(open, {
    card: '.sx-panel',
    backdrop: '.sx-veil',
    from: { autoAlpha: 0, xPercent: -50, y: 8, scale: 0.97 }
  })

  useLayoutEffect(() => {
    const session = usePaletteSearch.getState()
    if (open) session.reopen()
    else session.abortAi()
  }, [open])

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLElement>): void => {
      if (!e.defaultPrevented) handleTab(e)
    },
    [handleTab]
  )

  if (!shouldRender) return null

  return createPortal(
    <div ref={scopeRef} style={{ display: 'contents' }}>
      <div className="sx-veil" role="presentation" onClick={closeCommandPalette} />
      <section
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-label={t('search.title')}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="sx-panel"
      >
        <SearchSurface
          session={usePaletteSearch}
          active={open}
          onLeave={closeCommandPalette}
          onRun={leaveForCommand}
          onClose={closeCommandPalette}
          onPin={pin}
        />
      </section>
    </div>,
    document.body
  )
}
