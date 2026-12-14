import { useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { Plus, Save, Trash2 } from 'lucide-react'

import {
  MATTER_TAG_COLORS,
  MATTER_TAG_DEFAULT_COLOR,
  MATTER_TAG_DEFAULT_SHAPE,
  MATTER_TAG_SHAPES
} from '@shared/api/types/matter'
import type { MatterTagColor, MatterTagDefinition, MatterTagShape } from '@shared/api/types/matter'
import { EmptyState } from '@shared/components/feedback/EmptyState'
import { Button } from '@shared/components/ui/button'
import { ConfirmDialog } from '@shared/components/ui/ConfirmDialog'
import { HoverTip } from '@shared/components/ui/HoverTip'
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

  // 改成已有名字时先停下来等确认：合并不能撤销。
  const [mergeConfirm, setMergeConfirm] = useState<{
    name: string
    nextName: string
    count: number
  } | null>(null)
  const [newName, setNewName] = useState('')
  const listRef = useRef<HTMLDivElement>(null)
  const focusTagInput = (name: string): void => {
    requestAnimationFrame(() => {
      const target = [
        ...(listRef.current?.querySelectorAll<HTMLInputElement>('[data-tag-input]') ?? [])
      ].find((input) => input.dataset.tagInput === name)
      target?.focus()
    })
  }

  const [prevOpen, setPrevOpen] = useState(open)
  if (prevOpen !== open) {
    setPrevOpen(open)
    if (!open) {
      setRenameDrafts({})
      setMergeConfirm(null)
      setNewName('')
    }
  }

  // 行的 key 不能用名字：改名后整行重建，正在打字的输入框会被卸载、焦点丢掉。改名时把
  // 旧名字的 key 交给新名字。
  const [rowKeys, setRowKeys] = useState<ReadonlyMap<string, string>>(() => new Map())
  const rowKeyOf = (name: string): string => rowKeys.get(name) ?? name
  const moveRowKey = (from: string, to: string): void =>
    setRowKeys((current) => new Map(current).set(to, current.get(from) ?? from))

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
      if (!merging) {
        replaceTagInView(nextName, name)
        moveRowKey(nextName, name)
      }
    },
    onSuccess: (result, { name, nextName, merging }, { undo }) => {
      markRenaming(nextName, false)
      // 事项上的标签名也换了，列表和详情一起重拉。
      void invalidateMatterTags()
      const title = t('matters.tags.renamed', { name, nextName })
      if (merging) replaceTagInView(name, nextName)
      // 合并之后分不清哪些事项原来叫哪个名字，反向改名会把原本就叫新名字的事项一起改走。
      // 以后端为准：标签列表不数废纸篓里的事项，只在那里出现的同名标签前端看不到。
      if (merging) {
        toastSuccess(t('matters.tags.merged', { name, nextName }))
        return
      }
      if (result.merged) {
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

  const commitRename = (name: string, nextName: string, merging: boolean): void => {
    setRenameDrafts((current) => {
      const next = { ...current }
      delete next[name]
      return next
    })
    markRenaming(nextName, true)
    if (merging) {
      // 这一行会并进目标那一行，焦点跟过去。
      focusTagInput(nextName)
    } else {
      replaceTagInView(name, nextName)
      moveRowKey(name, nextName)
    }
    renameMutation.mutate({ name, nextName, merging })
  }

  const saveRename = (tag: MatterTagDefinition): void => {
    const nextName = normalizeMatterTagInput(renameDrafts[tag.name] ?? tag.name)
    if (!nextName || nextName === tag.name) return
    // 改成已有的名字等于合并，不能撤销，先确认。
    if (tags.some((other) => other.name === nextName)) {
      setMergeConfirm({ name: tag.name, nextName, count: tag.usage_count })
      return
    }
    commitRename(tag.name, nextName, false)
  }

  const cancelMerge = (): void => {
    if (!mergeConfirm) return
    focusTagInput(mergeConfirm.name)
    setMergeConfirm(null)
  }

  // 定义行可以先于任何事项存在：用默认样式建出来，样式在那一行里再改。
  const createMutation = useOptimisticMutation({
    mutationFn: async (name: string) => {
      // 同名标签可能刚被删掉、还在撤销窗口里：先把那次删除提交掉，不然到期时会连新建的一起删。
      await commitDeferredFor(MATTER_TAG_HIDE_SCOPE, name)
      return api.setTagStyle(
        name,
        { color: MATTER_TAG_DEFAULT_COLOR, shape: MATTER_TAG_DEFAULT_SHAPE },
        { reason: 'user_created_matter_tag' }
      )
    },
    optimistic: (name) => [
      patchCache<{ items: MatterTagDefinition[] }>(
        MATTER_TAGS_QUERY_KEY,
        (current) => ({
          ...current,
          items: [
            {
              name,
              color: MATTER_TAG_DEFAULT_COLOR,
              shape: MATTER_TAG_DEFAULT_SHAPE,
              usage_count: 0
            } as MatterTagDefinition,
            ...current.items.filter((tag) => tag.name !== name)
          ]
        }),
        { exact: true }
      )
    ],
    errorTitle: (name) => t('matters.tags.createFailed', { name }),
    errorDetail: (error) => matterWriteErrorText(error, t),
    onSuccess: () => void invalidateMatterTags()
  })
  const normalizedNewName = normalizeMatterTagInput(newName)
  const newNameTaken = tags.some((tag) => tag.name === normalizedNewName)
  const createTag = (): void => {
    if (!normalizedNewName || newNameTaken) return
    setNewName('')
    createMutation.mutate(normalizedNewName)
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

  const hasRenameEdits = tags.some((tag) => (renameDrafts[tag.name] ?? tag.name) !== tag.name)

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        dismiss={{
          dirty:
            newName.trim() !== '' ||
            hasRenameEdits ||
            renaming.size > 0 ||
            mergeConfirm !== null
        }}
        className="max-h-[84vh] max-w-2xl grid-rows-[auto_1fr_auto]"
        // 正在改名时 Esc 先放弃改名，再按一次才关对话框。拼音输入中的 Esc 归输入法。
        onEscapeKeyDown={(event) => {
          if (event.isComposing) event.preventDefault()
          else if (hasRenameEdits) {
            event.preventDefault()
            setRenameDrafts({})
          }
        }}
      >
        <DialogHeader>
          <DialogTitle>{t('matters.tags.managerTitle')}</DialogTitle>
          <DialogDescription>{t('matters.tags.managerDescription')}</DialogDescription>
        </DialogHeader>

        <div ref={listRef} className="min-h-0 overflow-y-auto pr-1 scrollbar-thin">
          <div className="mb-3">
            <div className="flex items-center gap-2">
              <Input
                value={newName}
                onChange={(event) => setNewName(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.nativeEvent.isComposing) createTag()
                }}
                placeholder={t('matters.tags.newTag')}
                aria-label={t('matters.tags.newTag')}
                aria-invalid={newNameTaken || undefined}
                className="min-w-0 flex-1"
              />
              <Button
                type="button"
                variant="secondary"
                disabled={!normalizedNewName || newNameTaken}
                onClick={createTag}
              >
                <Plus size={14} />
                {t('matters.tags.newTag')}
              </Button>
            </div>
            {newNameTaken ? (
              <p className="mt-1 text-aux text-warn">
                {t('matters.tags.newTagExists', { name: normalizedNewName })}
              </p>
            ) : null}
          </div>
          {tags.length === 0 ? (
            <EmptyState title={t('matters.tags.noTags')} hint={t('matters.tags.noTagsHint')} />
          ) : (
            <div className="space-y-2">
              {tags.map((tag, index) => {
                // 新建的标签可能正好叫某一行改名前的名字，两行 key 撞上时后一行退回用自己的名字。
                const rowKey = rowKeyOf(tag.name)
                const key = tags.slice(0, index).some((other) => rowKeyOf(other.name) === rowKey)
                  ? `${rowKey}\u0000${tag.name}`
                  : rowKey
                const draft = renameDrafts[tag.name] ?? tag.name
                const nextName = normalizeMatterTagInput(draft)
                const renameDirty = nextName.length > 0 && nextName !== tag.name
                const busy = renaming.has(tag.name)
                return (
                  <div
                    key={key}
                    className="rounded-[var(--r-card)] border border-ink-border bg-ink-1/70 p-3"
                  >
                    <div className="flex items-center gap-3">
                      <TagStylePopover tag={tag} onChange={(patch) => setTagStyle(tag, patch)} />
                      <Input
                        value={draft}
                        data-tag-input={tag.name}
                        // 提交期间只读不禁用：禁用会让浏览器把焦点挪走。
                        readOnly={busy}
                        aria-busy={busy || undefined}
                        onChange={(event) =>
                          setRenameDrafts((current) => ({
                            ...current,
                            [tag.name]: event.target.value
                          }))
                        }
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' && !event.nativeEvent.isComposing && !busy) {
                            saveRename(tag)
                          }
                        }}
                        aria-label={t('matters.tags.renamePlaceholder')}
                        className="min-w-0 flex-1"
                      />
                      <span className="w-20 text-right font-mono text-meta text-ink-fg-2">
                        {t('matters.tags.usageCount', { count: tag.usage_count })}
                      </span>
                      <HoverTip asChild text={t('matters.tags.saveRename', { name: tag.name })}>
                        <button
                          type="button"
                          disabled={!renameDirty || busy}
                          onClick={() => saveRename(tag)}
                          aria-label={t('matters.tags.saveRename', { name: tag.name })}
                          className="rounded-[var(--r-ctl)] p-1.5 text-ok transition-colors duration-fast ease-standard hover:bg-ink-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70 disabled:opacity-40"
                        >
                          <Save size={14} />
                        </button>
                      </HoverTip>
                      <HoverTip asChild text={t('matters.tags.delete', { name: tag.name })}>
                        <button
                          type="button"
                          onClick={() => deleteTag(tag)}
                          aria-label={t('matters.tags.delete', { name: tag.name })}
                          className="rounded-[var(--r-ctl)] p-1.5 text-ink-fg-2 transition-colors duration-fast ease-standard hover:bg-fail/10 hover:text-fail focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
                        >
                          <Trash2 size={14} />
                        </button>
                      </HoverTip>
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
      <ConfirmDialog
        open={mergeConfirm !== null}
        onOpenChange={(next) => {
          if (!next) cancelMerge()
        }}
        title={t('matters.tags.mergeTitle')}
        description={
          mergeConfirm
            ? t('matters.tags.mergeConfirm', {
                name: mergeConfirm.name,
                nextName: mergeConfirm.nextName,
                count: mergeConfirm.count
              })
            : ''
        }
        confirmLabel={
          mergeConfirm ? t('matters.tags.mergeAction', { nextName: mergeConfirm.nextName }) : ''
        }
        onConfirm={() => {
          if (!mergeConfirm) return
          setMergeConfirm(null)
          commitRename(mergeConfirm.name, mergeConfirm.nextName, true)
        }}
      />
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
      {/* HoverTip 包在 PopoverTrigger 外面：Trigger 的 Slot 要直接拿到 button 的 ref。 */}
      <HoverTip asChild text={t('matters.tags.style', { name: tag.name })}>
        <PopoverTrigger asChild>
          <button
            type="button"
            aria-label={t('matters.tags.style', { name: tag.name })}
            className="grid size-8 shrink-0 place-items-center rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 transition-[background-color,border-color,transform] duration-fast ease-standard hover:border-coral/40 hover:bg-ink-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70 active:scale-[0.96]"
          >
            <MatterTagMarker color={tag.color} shape={tag.shape} />
          </button>
        </PopoverTrigger>
      </HoverTip>
      <PopoverContent className="w-64 p-3">
        <div>
          <p className="mb-2 text-meta font-medium text-ink-fg-2">{t('matters.tags.shape')}</p>
          <div className="grid grid-cols-5 gap-1">
            {MATTER_TAG_SHAPES.map((shape) => (
              <HoverTip asChild key={shape} text={t(`matters.tags.shapes.${shape}`)}>
                <button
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
              </HoverTip>
            ))}
          </div>
        </div>
        <div className="mt-4">
          <p className="mb-2 text-meta font-medium text-ink-fg-2">{t('matters.tags.color')}</p>
          <div className="grid grid-cols-6 gap-1">
            {MATTER_TAG_COLORS.map((color) => (
              <HoverTip asChild key={color} text={t(`matters.tags.colors.${color}`)}>
                <button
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
              </HoverTip>
            ))}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}
