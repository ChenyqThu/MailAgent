// 「N 个文件有未保存的修改」：草稿留在本机，不打开那个文件就看不到，改过几个之后很容易忘。
// 树头放一个入口，点开列出这些文件，选一个直接跳过去；⌘K 里也能找到同样的列表。
// 文件已经读不到（多半是删掉了）时，那一项改成丢弃这份草稿：打开也只会看到「没能加载」。

import { useMemo, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useQueries } from '@tanstack/react-query'
import { PencilLine } from 'lucide-react'

import { useRegisterPaletteCommands } from '@shared/components/command/paletteCommands'
import { Popmenu, type PopmenuItem } from '@shared/components/ui/Popmenu'
import { offerUndo } from '@shared/lib/deferredCommit'
import { errorKindOf } from '@shared/lib/describeError'
import { useLibraryDrafts } from '@shared/state/library-drafts'

import { displayPath } from './fileMeta'
import { fetchDetail, libQk, useLibraryApi } from './hooks'

interface DraftFile {
  id: number
  /** 还在读文件详情时为 null。 */
  name: string | null
  path: string | null
  /** 文件已经不在了（读详情得到「不存在」）。 */
  gone: boolean
  /** 读详情失败，但不是因为文件不在了（比如后台服务一时连不上）：仍能打开。 */
  unreadable: boolean
}

function useDraftFiles(): DraftFile[] {
  const api = useLibraryApi()
  const drafts = useLibraryDrafts((s) => s.drafts)
  const ids = useMemo(() => Object.keys(drafts).map(Number), [drafts])
  const details = useQueries({
    queries: ids.map((id) => ({
      queryKey: libQk.file({ id }),
      queryFn: () => fetchDetail(api, { id }),
      staleTime: 60_000
    }))
  })
  return ids.map((id, index) => {
    const detail = details[index]
    const file = detail?.data
    const gone = detail?.isError === true && errorKindOf(detail.error) === 'notFound'
    return {
      id,
      name: file?.filename ?? null,
      path: file?.parent_path ?? null,
      gone,
      unreadable: detail?.isError === true && !gone
    }
  })
}

export function UnsavedDraftsMenu({
  onOpenFile
}: {
  onOpenFile(fileId: number): void
}): ReactElement | null {
  const { t } = useTranslation()
  const files = useDraftFiles()
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement | null>(null)

  const nameOf = (file: DraftFile): string =>
    file.gone
      ? t('library.tree.draftGone')
      : file.unreadable
        ? t('library.tree.draftUnreadable')
        : (file.name ?? t('library.tree.draftLoading'))
  const discard = (id: number): void => {
    const draft = useLibraryDrafts.getState().drafts[id]
    if (draft === undefined) return
    useLibraryDrafts.getState().clear(id)
    offerUndo({
      title: t('library.preview.discardedToast'),
      undo: () => useLibraryDrafts.getState().set(id, draft)
    })
  }

  useRegisterPaletteCommands(
    'library-drafts',
    files.map((file) => ({
      id: `draft-${file.id}`,
      label: file.gone ? `${nameOf(file)} · ${t('library.tree.draftDiscard')}` : nameOf(file),
      keywords: ['draft', 'unsaved', '草稿', '未保存'],
      icon: PencilLine,
      run: () => (file.gone ? discard(file.id) : onOpenFile(file.id))
    })),
    { title: t('library.tree.draftsMenu'), level: 'page', enabled: files.length > 0 }
  )

  if (files.length === 0) return null
  const items: PopmenuItem[] = files.map((file) =>
    file.gone
      ? {
          kind: 'action',
          id: String(file.id),
          label: nameOf(file),
          description: t('library.tree.draftDiscard'),
          tone: 'danger',
          onSelect: () => discard(file.id)
        }
      : {
          kind: 'action',
          id: String(file.id),
          label: nameOf(file),
          description: file.path === null ? undefined : displayPath(file.path, t),
          onSelect: () => onOpenFile(file.id)
        }
  )
  return (
    <div className="relative mt-2">
      <button
        ref={trigger}
        type="button"
        aria-haspopup="menu"
        aria-expanded={open}
        data-testid="library-drafts-entry"
        onClick={() => setOpen((v) => !v)}
        className="flex h-[26px] w-full items-center gap-1.5 rounded-[var(--r-ctl)] px-2 text-left text-meta text-warn transition-colors duration-fast hover:bg-warn/[0.08]"
      >
        <PencilLine size={12} strokeWidth={2} aria-hidden />
        <span className="flex-1 truncate">{t('library.tree.drafts', { n: files.length })}</span>
      </button>
      <Popmenu
        open={open}
        onClose={() => setOpen(false)}
        ariaLabel={t('library.tree.draftsMenu')}
        items={items}
        triggerRef={trigger}
        align="start"
        width={260}
      />
    </div>
  )
}
