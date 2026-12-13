import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Pencil, Save, X } from 'lucide-react'

import { HoverTip } from '@shared/components/ui/HoverTip'
import { Input } from '@shared/components/ui/input'

import { isEnterKey, isEscapeKey } from '../matterKeys'
import { clearMatterEditDraft, readMatterEditDraft, writeMatterEditDraft } from './matterEditDrafts'

/** 详情头的标题，就地编辑。调用方要按事项给 key：草稿按事项暂存，不能跟着页面带到下一条。 */
export function MatterTitleEditor({
  matterId,
  title,
  saving,
  onSave
}: {
  matterId: string
  title: string
  saving: boolean
  onSave(title: string, onSaved: () => void): void
}): React.ReactElement {
  const { t } = useTranslation()
  const draftKey = `${matterId}:title`
  const [draft, setDraft] = useState<string | null>(
    () => readMatterEditDraft<string>(draftKey) ?? null
  )
  // 恢复出来的编辑态不抢焦点（同 GoalCard）。
  const [focusOnEdit, setFocusOnEdit] = useState(false)
  useEffect(() => {
    if (draft !== null) writeMatterEditDraft(draftKey, draft)
  }, [draftKey, draft])

  const close = (): void => {
    clearMatterEditDraft(draftKey)
    setDraft(null)
  }

  if (draft === null) {
    return (
      <>
        <h1 className="min-w-0 text-subj font-semibold text-ink-fg">{title}</h1>
        <HoverTip asChild text={t('matters.detail.editTitle')}>
          <button
            type="button"
            onClick={() => {
              setFocusOnEdit(true)
              setDraft(title)
            }}
            aria-label={t('matters.detail.editTitle')}
            className="rounded-[var(--r-ctl)] p-1.5 text-ink-fg-3 transition-[color,background-color,transform] duration-fast ease-standard hover:bg-ink-3 hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70 active:scale-[0.96]"
          >
            <Pencil size={13} />
          </button>
        </HoverTip>
      </>
    )
  }

  const save = (): void => {
    const next = draft.trim()
    if (saving) return
    if (!next || next === title) {
      close()
      return
    }
    onSave(next, close)
  }

  return (
    <>
      <Input
        autoFocus={focusOnEdit}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (isEnterKey(event)) save()
          if (isEscapeKey(event)) close()
        }}
        aria-label={t('matters.detail.title')}
        className="h-8 min-w-0 flex-1 px-2 text-subj font-semibold"
      />
      <HoverTip asChild text={t('matters.actions.save')}>
        <button
          type="button"
          disabled={!draft.trim() || saving}
          onClick={save}
          aria-label={t('matters.actions.save')}
          className="rounded-[var(--r-ctl)] p-1.5 text-ok transition-colors duration-fast ease-standard hover:bg-ink-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70 disabled:opacity-50"
        >
          <Save size={14} />
        </button>
      </HoverTip>
      <button
        type="button"
        onClick={close}
        aria-label={t('matters.actions.cancel')}
        className="rounded-[var(--r-ctl)] p-1.5 text-ink-fg-2 transition-colors duration-fast ease-standard hover:bg-ink-3 hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
      >
        <X size={14} />
      </button>
    </>
  )
}
