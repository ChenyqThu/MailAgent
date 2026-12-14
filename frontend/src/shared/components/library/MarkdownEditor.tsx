// markdown 三态（design §2.4 / §4；mockup C2）：只读（Streamdown，F1 剥 frontmatter 渲成文件头元信息）
// → 编辑（textarea + 变更说明 + 保存 / 放弃修改）→ 保存冲突（409）。
//
// 没保存的文本不在组件里，在 `state/library-drafts`：换文件、返回、挂载切成只读（F5）、应用重启，
// 草稿都还在，下次进编辑态接着改。只有保存成功和「放弃修改」会清掉它，后者可以撤销。
//
// 保存走 CAS：`PUT /library/file/{id}` 带打开时读到的 `content_hash`。撞 409 三件事：
// 提示「已被改动」、显示当前版本（🔴 靠重拉 `GET /library/file/{id}`，409 body 到不了 UI）、
// 保留我的文本不丢。「用我的覆盖」= 拿当前版本的 hash 再写一次；「放弃」= 回到当前版本。

import { useCallback, useEffect, useRef, useState, type ReactElement } from 'react'
import { useTranslation } from 'react-i18next'
import { useQueryClient } from '@tanstack/react-query'
import { TriangleAlert } from 'lucide-react'

import { isLibraryVersionConflict } from '@shared/api/library'
import type { LibraryFileDetail } from '@shared/api/types/library'
import { TranslatedBody } from '@shared/components/email/TranslatedBody'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { formatFileSize } from '@shared/format'
import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { cn } from '@shared/lib/cn'
import { offerUndo } from '@shared/lib/deferredCommit'
import { toastFailure } from '@shared/lib/toastFailure'
import { useLibraryDraft, useLibraryDrafts } from '@shared/state/library-drafts'

import { toastLibraryFailure } from './failure'
import { libraryErrorReason, stripFrontmatter, type FrontmatterMeta } from './fileMeta'
import { isLibraryContentKey, LIBRARY_CONTENT_ATTR } from './libraryKeys'
import { libQk, useInvalidateLibrary, useLibraryApi, useRefetchDetail } from './hooks'
import { Notice, Pill } from './parts'

export type MarkdownMode = 'read' | 'edit'

export function FrontmatterLine({ meta }: { meta: FrontmatterMeta | null }): ReactElement | null {
  if (!meta || (!meta.title && !meta.summary && meta.tags.length === 0)) return null
  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-2 gap-y-1 border-b border-ink-border-soft pb-2 text-meta text-ink-fg-2">
      {meta.title ? <span className="font-medium text-ink-fg">{meta.title}</span> : null}
      {meta.summary ? <span className="min-w-0 truncate">{meta.summary}</span> : null}
      {meta.tags.map((tag) => (
        <Pill key={tag} tone="ink">
          {tag}
        </Pill>
      ))}
    </div>
  )
}

/** 这次撤销没做成：放弃之后用户又在同一个文件里写了新的内容，恢复会盖掉它。 */
class NewerDraftError extends Error {}

/** 「已保存」在保存按钮旁停留多久。 */
const SAVED_NOTE_MS = 2500

interface Props {
  file: LibraryFileDetail
  mode: MarkdownMode
  /** 现在不能写（只读挂载、挂载不可用、投影行、太大读不出正文、不是 UTF-8）：草稿留着，但不给「继续编辑」。 */
  readonly: boolean
  onModeChange(next: MarkdownMode): void
  /** 保存成功之后，参数是刚存进去的正文。 */
  onSaved?(content: string): void
}

export function MarkdownEditor({
  file,
  mode,
  readonly,
  onModeChange,
  onSaved
}: Props): ReactElement {
  const { t } = useTranslation()
  const api = useLibraryApi()
  const qc = useQueryClient()
  const invalidate = useInvalidateLibrary()
  const refetchDetail = useRefetchDetail()
  const content = file.content ?? ''
  const draft = useLibraryDraft(file.id)
  const text = draft?.text ?? content
  const note = draft?.note ?? ''
  const [saving, setSaving] = useState<'save' | 'overwrite' | null>(null)
  const boxRef = useRef<HTMLTextAreaElement>(null)
  const editAreaRef = useRef<HTMLDivElement>(null)
  // 存好了不弹提示（⌘S 按得勤，提示会排成一串），在保存按钮旁短暂写一句。
  const [justSaved, setJustSaved] = useState(false)
  useEffect(() => {
    if (!justSaved) return
    const timer = window.setTimeout(() => setJustSaved(false), SAVED_NOTE_MS)
    return () => window.clearTimeout(timer)
  }, [justSaved])

  // 草稿是照着旧版本起的，文件已经变了 —— 保存时撞 409、应用重启后恢复草稿、编辑期间被别处改动，
  // 三种来路都落在这里。普通保存的途中不算：那时的「变了」就是自己刚写进去的。
  const conflicted =
    draft !== undefined && draft.baseHash !== file.content_hash && saving !== 'save'

  function edit(patch: { text?: string; note?: string }): void {
    if (file.id === null) return
    const next = {
      text: patch.text ?? text,
      note: patch.note ?? note,
      baseHash: draft?.baseHash ?? file.content_hash
    }
    const unchanged =
      next.text === content && next.note === '' && next.baseHash === file.content_hash
    const { set, clear } = useLibraryDrafts.getState()
    if (unchanged) clear(file.id)
    else set(file.id, next)
  }

  function discard(): void {
    onModeChange('read')
    if (file.id === null || draft === undefined) return
    const id = file.id
    useLibraryDrafts.getState().clear(id)
    offerUndo({
      title: t('library.preview.discardedToast'),
      undo: () => {
        const { drafts, set } = useLibraryDrafts.getState()
        if (drafts[id] !== undefined) throw new NewerDraftError()
        set(id, draft)
        onModeChange('edit')
      },
      onUndoError: (err) =>
        toastFailure({
          title: t('undo.failed'),
          error: err instanceof NewerDraftError ? null : err,
          detail:
            err instanceof NewerDraftError ? t('library.preview.discardUndoBlocked') : undefined,
          t
        })
    })
  }

  async function write(expectedHash: string | null): Promise<void> {
    if (file.id === null || draft === undefined) return
    const id = file.id
    setSaving(conflicted ? 'overwrite' : 'save')
    try {
      const saved = await api.writeFile(id, {
        content: draft.text,
        expected_hash: expectedHash,
        change_note: draft.note.trim() === '' ? undefined : draft.note.trim()
      })
      qc.setQueryData<LibraryFileDetail>(
        libQk.file({ id }),
        (current) => current && { ...current, ...saved, content: draft.text }
      )
      // react-query 到下一个宏任务才把新正文通知给组件。先清草稿的话，编辑框会用旧正文闪一帧。
      await new Promise((resolve) => setTimeout(resolve, 0))
      const { drafts, set, clear } = useLibraryDrafts.getState()
      const latest = drafts[id]
      // 存完留在编辑里，和写邮件的 ⌘S 一样；收起编辑走 Esc 或「放弃修改」。
      if (latest !== undefined && latest.text !== draft.text) {
        // 保存途中又敲了字：这部分还没存，留在编辑框里接着改。
        set(id, { text: latest.text, note: '', baseHash: saved.content_hash })
      } else {
        clear(id)
      }
      // 点「保存」按钮时焦点在按钮上：交还编辑框，接着打字不会落到资料库的单键命令上。
      const active = document.activeElement
      if (
        active === document.body ||
        (active instanceof HTMLButtonElement && editAreaRef.current?.contains(active) === true)
      ) {
        boxRef.current?.focus({ preventScroll: true })
      }
      void invalidate.changed({ folders: [file.parent_path], fileId: id })
      setJustSaved(true)
      onSaved?.(draft.text)
    } catch (err) {
      if (isLibraryVersionConflict(err)) {
        // 重拉之后 `content_hash` 变了，`conflicted` 随之成立；我的文本原样留在草稿里。
        try {
          await refetchDetail({ id })
        } catch (refetchErr) {
          toastLibraryFailure(t('library.preview.saveFailedToast'), refetchErr, t)
        }
      } else {
        toastLibraryFailure(t('library.preview.saveFailedToast'), err, t)
        // 文件在编辑途中换成了别的编码：重取详情，界面随之改成只读并说明原因，草稿还在。
        if (libraryErrorReason(err) === 'not_utf8') void invalidate.file({ id })
      }
    } finally {
      setSaving(null)
    }
  }

  const canSave = saving === null && draft !== undefined && !conflicted
  // 每次渲染都换新的 handler：保存要用到最新的草稿和 hash。
  useKeymapShortcut(
    'librarySave',
    (event) => {
      if (!isLibraryContentKey(event)) return false
      event.preventDefault()
      if (canSave) void write(file.content_hash)
      return true
    },
    { enabled: mode === 'edit' }
  )
  // 等同「收起编辑」：草稿留着。
  const collapse = useCallback(
    (event: KeyboardEvent): boolean => {
      if (event.isComposing || !isLibraryContentKey(event)) return false
      event.preventDefault()
      // 编辑框随后就没了：焦点先交给内容区，Tab 才会从这里接着走。
      if (event.target instanceof HTMLElement)
        event.target
          .closest<HTMLElement>(`[${LIBRARY_CONTENT_ATTR}]`)
          ?.focus({ preventScroll: true })
      onModeChange('read')
      return true
    },
    [onModeChange]
  )
  useKeymapShortcut('libraryBack', collapse, { enabled: mode === 'edit', allowInEditable: true })

  if (mode === 'read') {
    const { body, meta } = stripFrontmatter(content)
    return (
      <div className="px-5 py-4">
        {draft !== undefined ? (
          <Notice tone="warn" className="mb-3">
            <span className="flex flex-wrap items-center justify-between gap-2">
              {t('library.preview.unsavedNotice')}
              {readonly ? null : (
                <Button size="sm" variant="secondary" onClick={() => onModeChange('edit')}>
                  {t('library.preview.resumeEdit')}
                </Button>
              )}
            </span>
          </Notice>
        ) : null}
        {file.is_utf8 === false ? (
          <Notice tone="warn" className="mb-3">
            {t('library.preview.notUtf8')}
          </Notice>
        ) : null}
        <FrontmatterLine meta={meta} />
        {file.content === null && file.status === 'present' ? (
          <Notice tone="info">
            {t('library.preview.tooLargeToEdit', { size: formatFileSize(file.size_bytes ?? 0) })}
          </Notice>
        ) : body.trim() === '' ? (
          <div className="text-aux text-ink-fg-3">{t('library.preview.noContent')}</div>
        ) : (
          <TranslatedBody text={body} />
        )}
      </div>
    )
  }

  const current = conflicted ? stripFrontmatter(content) : null
  return (
    <div ref={editAreaRef} className="flex min-h-0 flex-1 flex-col gap-3 px-5 py-4">
      {current !== null ? (
        <div
          role="alert"
          className="rounded-[var(--r-card)] border border-warn/35 bg-warn/[0.07] px-3 py-2"
        >
          <div className="flex items-center gap-1.5 text-aux font-medium text-warn">
            <TriangleAlert size={14} strokeWidth={2} aria-hidden />
            {t('library.preview.conflictTitle')}
          </div>
          <p className="mt-1 text-aux leading-relaxed text-ink-fg-1">
            {t('library.preview.conflictBody')}
          </p>
          <div className="mt-2 flex items-center gap-1.5">
            <Button
              size="sm"
              disabled={saving !== null}
              onClick={() => void write(file.content_hash)}
            >
              {t('library.preview.conflictKeepMine')}
            </Button>
            <Button size="sm" variant="secondary" disabled={saving !== null} onClick={discard}>
              {t('library.preview.conflictDiscard')}
            </Button>
          </div>
        </div>
      ) : null}
      {/* 有没有冲突，编辑框都在同一个位置上：冲突可能在打字途中出现，换位置会重建输入框、丢焦点。 */}
      <div className={cn('grid min-h-0 flex-1 gap-3', current !== null && 'grid-cols-2')}>
        <div className="flex min-h-0 flex-col">
          {current !== null ? (
            <div className="mb-1 text-aux text-ink-fg-3">{t('library.preview.mineUnsaved')}</div>
          ) : null}
          <div className="flex min-h-0 flex-1 flex-col gap-2">
            <textarea
              ref={boxRef}
              autoFocus
              value={text}
              onChange={(e) => edit({ text: e.target.value })}
              spellCheck={false}
              aria-label={t('library.actions.edit')}
              className="min-h-[260px] flex-1 resize-y rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 px-3 py-2 font-mono text-aux leading-6 text-ink-fg outline-none transition-colors duration-fast focus-visible:border-coral/60 focus-visible:ring-2 focus-visible:ring-coral/70"
            />
            <div className="flex items-center gap-2">
              <input
                value={note}
                onChange={(e) => edit({ note: e.target.value })}
                placeholder={t('library.history.changeNotePlaceholder')}
                aria-label={t('library.history.changeNoteLabel')}
                className="h-8 min-w-0 flex-1 rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 px-2.5 text-aux text-ink-fg outline-none placeholder:text-ink-fg-3 focus-visible:border-coral/60"
              />
              {justSaved ? (
                <span role="status" className="shrink-0 text-aux text-ink-fg-3">
                  {t('library.preview.savedInline')}
                </span>
              ) : null}
              <Button size="sm" variant="ghost" disabled={saving !== null} onClick={discard}>
                {t('library.preview.discardEdit')}
              </Button>
              <HoverTip asChild text={t('common.save')} shortcut="librarySave">
                <Button
                  size="sm"
                  disabled={!canSave && saving !== 'save'}
                  pending={saving === 'save'}
                  pendingLabel={t('library.preview.saving')}
                  onClick={() => void write(file.content_hash)}
                >
                  {t('common.save')}
                </Button>
              </HoverTip>
            </div>
          </div>
        </div>
        {current !== null ? (
          <div className="flex min-h-0 flex-col">
            <div className="mb-1 text-aux text-ink-fg-3">{t('library.preview.currentVersion')}</div>
            <div
              data-testid="library-conflict-current"
              className="min-h-0 flex-1 overflow-y-auto rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 px-3 py-2 scrollbar-thin"
            >
              <FrontmatterLine meta={current.meta} />
              <TranslatedBody text={current.body} />
            </div>
          </div>
        ) : null}
      </div>
    </div>
  )
}
