import { useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Save, Trash2 } from 'lucide-react'

import { MATTER_TAG_COLORS, MATTER_TAG_SHAPES } from '@shared/api/types/matter'
import type { MatterTagColor, MatterTagDefinition, MatterTagShape } from '@shared/api/types/matter'
import { EmptyState } from '@shared/components/feedback/EmptyState'
import { Button } from '@shared/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@shared/components/ui/dialog'
import { Input } from '@shared/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@shared/components/ui/popover'
import {
  patchCache,
  useOptimisticMutation,
  type CachePatch
} from '@shared/hooks/useOptimisticMutation'
import { cn } from '@shared/lib/cn'
import {
  commitDeferredFor,
  deferCommit,
  offerUndo,
  useDeferredHidden
} from '@shared/lib/deferredCommit'
import { errorKindOf } from '@shared/lib/describeError'
import { qk } from '@shared/lib/queryKeys'
import { toastSuccess } from '@shared/state/toast'

import { useMattersApi } from './hooks'
import { MatterTagMarker } from './MatterTagMarker'
import { MATTER_TAG_HIDE_SCOPE, MATTER_TAGS_QUERY_KEY, normalizeMatterTagInput } from './matterTags'
import { useMatterWorkspace } from './matterWorkspaceStore'
import { matterWriteErrorText, toastMatterFailure } from './matterWriteErrorText'

interface RenameWrite {
  name: string
  nextName: string
  merging: boolean
}

interface MatterTagManagerModalProps {
  open: boolean
  tags: readonly MatterTagDefinition[]
  onOpenChange(open: boolean): void
}

function swatchStyle(color: MatterTagColor): React.CSSProperties {
  return { backgroundColor: `rgb(var(${color}))` }
}

export function MatterTagManagerModal({
  open,
  tags: allTags,
  onOpenChange
}: MatterTagManagerModalProps): React.ReactElement {
  const { t } = useTranslation()
  const api = useMattersApi()
  const queryClient = useQueryClient()
  const [renameDrafts, setRenameDrafts] = useState<Record<string, string>>({})
  const pendingDelete = useDeferredHidden(MATTER_TAG_HIDE_SCOPE)
  const tags = allTags.filter((tag) => !pendingDelete.has(tag.name))

  const [prevOpen, setPrevOpen] = useState(open)
  if (prevOpen !== open) {
    setPrevOpen(open)
    if (!open) setRenameDrafts({})
  }

  const replaceTagInView = useMatterWorkspace((state) => state.replaceTagInView)
  const invalidateMatterTags = async (): Promise<void> => {
    await queryClient.invalidateQueries({ queryKey: qk.matters.all() })
  }

  // 同一个标签连着改几次时排队写，后点的不会先落库再被前一次盖掉。
  const styleWrites = useRef(new Map<string, Promise<unknown>>())
  const styleMutation = useOptimisticMutation({
    mutationFn: ({
      name,
      color,
      shape
    }: {
      name: string
      color: MatterTagColor
      shape: MatterTagShape
    }) => {
      const before = styleWrites.current.get(name) ?? Promise.resolve()
      const write = before
        .catch(() => undefined)
        .then(() =>
          api.setTagStyle(name, { color, shape }, { reason: 'user_updated_matter_tag_style' })
        )
      styleWrites.current.set(name, write)
      return write
    },
    optimistic: ({ name, color, shape }) => [
      patchCache<{ items: MatterTagDefinition[] }>(
        MATTER_TAGS_QUERY_KEY,
        (current) => ({
          ...current,
          items: current.items.map((tag) => (tag.name === name ? { ...tag, color, shape } : tag))
        }),
        { exact: true }
      )
    ],
    errorTitle: t('matters.tags.styleFailed')
  })

  // 正在提交改名的标签（按新名字记），只锁这几行。
  const [renaming, setRenaming] = useState<ReadonlySet<string>>(() => new Set())
  const markRenaming = (name: string, on: boolean): void =>
    setRenaming((current) => {
      const next = new Set(current)
      if (on) next.add(name)
      else next.delete(name)
      return next
    })
  const renameInCache = (from: string, to: string): CachePatch =>
    patchCache<{ items: MatterTagDefinition[] }>(
      MATTER_TAGS_QUERY_KEY,
      (current) => ({
        ...current,
        // 改成已有的名字等于合并，只留一行。
        items: current.items.some((tag) => tag.name === to)
          ? current.items.filter((tag) => tag.name !== from)
          : current.items.map((tag) => (tag.name === from ? { ...tag, name: to } : tag))
      }),
      { exact: true }
    )
  const renameMutation = useOptimisticMutation({
    mutationFn: async ({ name, nextName }: RenameWrite) => {
      // 新名字可能刚被删掉、还在撤销窗口里：先把那次删除提交掉，不然到期时会连改名后的
      // 标签一起删。
      await commitDeferredFor(MATTER_TAG_HIDE_SCOPE, nextName)
      return api.renameTag(name, nextName, { reason: 'user_renamed_matter_tag' })
    },
    optimistic: ({ name, nextName }) => [renameInCache(name, nextName)],
    errorTitle: ({ name, nextName }) => t('matters.tags.renameFailed', { name, nextName }),
    errorDetail: (error) => matterWriteErrorText(error, t),
    onError: (_error, { name, nextName, merging }) => {
      markRenaming(nextName, false)
      if (!merging) replaceTagInView(nextName, name)
    },
    onSuccess: (result, { name, nextName, merging }, { undo }) => {
      markRenaming(nextName, false)
      // 事项上的标签名也换了，列表和详情一起重拉。
      void invalidateMatterTags()
      const title = t('matters.tags.renamed', { name, nextName })
      if (merging) replaceTagInView(name, nextName)
      // 合并之后分不清哪些事项原来叫哪个名字，反向改名会把原本就叫新名字的事项一起改走。
      // 以后端为准：标签列表不数废纸篓里的事项，只在那里出现的同名标签前端看不到。
      if (result.merged ?? merging) {
        toastSuccess(title)
        return
      }
      offerUndo({
        title,
        undo: () =>
          undo(() => api.renameTag(nextName, name, { reason: 'user_undid_matter_tag_rename' })),
        onUndone: () => {
          replaceTagInView(nextName, name)
          void invalidateMatterTags()
        }
      })
    }
  })

  // 服务端没有反向接口（撤销要按事项逐个补回标签），所以用延迟提交：窗口结束才真正删除。
  const deleteTag = ({ name, usage_count: count }: MatterTagDefinition): void => {
    deferCommit({
      title: t('matters.tags.deletedDetail', { name, count }),
      hide: { scope: MATTER_TAG_HIDE_SCOPE, ids: [name] },
      commit: async () => {
        try {
          await api.deleteTag(name, { reason: 'user_deleted_matter_tag' })
        } catch (error) {
          // 没有定义行的标签从最后一个事项上摘掉之后就不存在了，窗口内可能发生。
          if (errorKindOf(error) !== 'notFound') throw error
        }
        await invalidateMatterTags()
        replaceTagInView(name, null)
      },
      onError: (error) => toastMatterFailure(t('matters.tags.deleteFailed'), error, t)
    })
  }

  const saveRename = (tag: MatterTagDefinition): void => {
    const nextName = normalizeMatterTagInput(renameDrafts[tag.name] ?? tag.name)
    if (!nextName || nextName === tag.name) return
    setRenameDrafts((current) => {
      const next = { ...current }
      delete next[tag.name]
      return next
    })
    // 改成已有的名字等于合并。
    const merging = tags.some((other) => other.name === nextName)
    markRenaming(nextName, true)
    if (!merging) replaceTagInView(tag.name, nextName)
    renameMutation.mutate({ name: tag.name, nextName, merging })
  }

  const setTagStyle = (
    tag: MatterTagDefinition,
    patch: Partial<Pick<MatterTagDefinition, 'color' | 'shape'>>
  ): void => {
    const color = patch.color ?? tag.color
    const shape = patch.shape ?? tag.shape
    if (color === tag.color && shape === tag.shape) return
    styleMutation.mutate({ name: tag.name, color, shape })
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="max-h-[84vh] max-w-2xl grid-rows-[auto_1fr_auto]"
        // 正在改名时 Esc 先放弃改名，再按一次才关对话框。拼音输入中的 Esc 归输入法。
        onEscapeKeyDown={(event) => {
          if (event.isComposing) event.preventDefault()
          else if (tags.some((tag) => (renameDrafts[tag.name] ?? tag.name) !== tag.name)) {
            event.preventDefault()
            setRenameDrafts({})
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{t('matters.tags.managerTitle')}</DialogTitle>
          <DialogDescription>{t('matters.tags.managerDescription')}</DialogDescription>
        </DialogHeader>

        <div className="min-h-0 overflow-y-auto pr-1 scrollbar-thin">
          {tags.length === 0 ? (
            <EmptyState title={t('matters.tags.noTags')} />
          ) : (
            <div className="space-y-2">
              {tags.map((tag) => {
                const draft = renameDrafts[tag.name] ?? tag.name
                const nextName = normalizeMatterTagInput(draft)
                const renameDirty = nextName.length > 0 && nextName !== tag.name
                return (
                  <div
                    key={tag.name}
                    className="rounded-[var(--r-card)] border border-ink-border bg-ink-1/70 p-3"
                  >
                    <div className="flex items-center gap-3">
                      <TagStylePopover tag={tag} onChange={(patch) => setTagStyle(tag, patch)} />
                      <Input
                        value={draft}
                        disabled={renaming.has(tag.name)}
                        onChange={(event) =>
                          setRenameDrafts((current) => ({
                            ...current,
                            [tag.name]: event.target.value
                          }))
                        }
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                            saveRename(tag)
                          }
                        }}
                        aria-label={t('matters.tags.renamePlaceholder')}
                        className="min-w-0 flex-1"
                      />
                      <span className="w-20 text-right font-mono text-meta text-ink-fg-2">
                        {t('matters.tags.usageCount', { count: tag.usage_count })}
                      </span>
                      <button
                        type="button"
                        disabled={!renameDirty || renaming.has(tag.name)}
                        onClick={() => saveRename(tag)}
                        aria-label={t('matters.tags.saveRename', { name: tag.name })}
                        className="rounded-[var(--r-ctl)] p-1.5 text-ok transition-colors duration-fast ease-standard hover:bg-ink-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70 disabled:opacity-40"
                      >
                        <Save size={14} />
                      </button>
                      <button
                        type="button"
                        onClick={() => deleteTag(tag)}
                        aria-label={t('matters.tags.delete', { name: tag.name })}
                        className="rounded-[var(--r-ctl)] p-1.5 text-ink-fg-2 transition-colors duration-fast ease-standard hover:bg-fail/10 hover:text-fail focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="secondary" onClick={() => onOpenChange(false)}>
            {t('common.close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

interface TagStylePopoverProps {
  tag: MatterTagDefinition
  onChange(patch: Partial<Pick<MatterTagDefinition, 'color' | 'shape'>>): void
}

function TagStylePopover({ tag, onChange }: TagStylePopoverProps): React.ReactElement {
  const { t } = useTranslation()
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t('matters.tags.style', { name: tag.name })}
          className="grid size-8 shrink-0 place-items-center rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 transition-[background-color,border-color,transform] duration-fast ease-standard hover:border-coral/40 hover:bg-ink-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70 active:scale-[0.96]"
        >
          <MatterTagMarker color={tag.color} shape={tag.shape} />
        </button>
      </PopoverTrigger>
      <PopoverContent className="w-64 p-3">
        <div>
          <p className="mb-2 text-meta font-medium text-ink-fg-2">{t('matters.tags.shape')}</p>
          <div className="grid grid-cols-5 gap-1">
            {MATTER_TAG_SHAPES.map((shape) => (
              <button
                key={shape}
                type="button"
                aria-label={t(`matters.tags.shapes.${shape}`)}
                aria-pressed={tag.shape === shape}
                onClick={() => onChange({ shape })}
                className={cn(
                  'grid size-8 place-items-center rounded-[var(--r-ctl)] border transition-colors duration-fast ease-standard',
                  tag.shape === shape
                    ? 'border-coral/50 bg-coral/10'
                    : 'border-ink-border hover:bg-ink-3'
                )}
              >
                <MatterTagMarker color={tag.color} shape={shape} />
              </button>
            ))}
          </div>
        </div>
        <div className="mt-4">
          <p className="mb-2 text-meta font-medium text-ink-fg-2">{t('matters.tags.color')}</p>
          <div className="grid grid-cols-6 gap-1">
            {MATTER_TAG_COLORS.map((color) => (
              <button
                key={color}
                type="button"
                aria-label={t(`matters.tags.colors.${color}`)}
                aria-pressed={tag.color === color}
                onClick={() => onChange({ color })}
                className={cn(
                  'grid size-8 place-items-center rounded-[var(--r-ctl)] border transition-colors duration-fast ease-standard',
                  tag.color === color
                    ? 'border-coral/50 bg-coral/10'
                    : 'border-ink-border hover:bg-ink-3'
                )}
              >
                <span
                  aria-hidden="true"
                  className="h-4 w-4 rounded-full"
                  style={swatchStyle(color)}
                />
              </button>
            ))}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}
