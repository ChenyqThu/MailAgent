// 「助手该知道什么」面板：背景和目标，用户自己写的两段，助手只读、不能直接改。下面写明每次对话
// 和跟进会带上哪些内容（由调用方放进来）。

import { useEffect, useId, useState } from 'react'
import { useTranslation } from 'react-i18next'

import type { Matter } from '@shared/api/types/matter'
import { TranslatedBody } from '@shared/components/email/TranslatedBody'
import { Button } from '@shared/components/ui/button'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { useDraft } from '@shared/hooks/useDraft'
import { useKeymapPresence } from '@shared/hooks/useKeymapShortcut'

import { isEscapeKey, isSubmitKey } from '../matterKeys'

export function MatterBriefPanel({
  matter,
  saving,
  startEditing,
  onSave,
  children
}: {
  matter: Matter
  saving: boolean
  /** 从「写下目标」打开：直接进编辑。 */
  startEditing: boolean
  onSave(prose: { background: string; goal: string }, onSaved: () => void): void
  children?: React.ReactNode
}): React.ReactElement {
  const { t } = useTranslation()
  const fieldId = useId()
  const draftKey = `${matter.public_id}:prose`
  const {
    draft: kept,
    save: saveDraft,
    clear: dropDraft
  } = useDraft<{ background: string; goal: string }>(draftKey)
  const [proseEditing, setProseEditing] = useState(() => startEditing || kept !== undefined)
  const [proseDraft, setProseDraft] = useState(
    () => kept ?? { background: matter.background, goal: matter.goal }
  )
  // 恢复出来的编辑态不抢焦点：用 J/K 翻到这条事项时，按键不能落进输入框。
  const [focusOnEdit, setFocusOnEdit] = useState(startEditing)
  useEffect(() => {
    if (proseEditing) saveDraft(proseDraft)
  }, [saveDraft, proseEditing, proseDraft])
  useKeymapPresence(['mattersSubmit'], proseEditing)
  const proseDirty = proseDraft.background !== matter.background || proseDraft.goal !== matter.goal

  const [prevProseSync, setPrevProseSync] = useState(() => ({
    editing: proseEditing,
    background: matter.background,
    goal: matter.goal
  }))
  if (
    prevProseSync.editing !== proseEditing ||
    prevProseSync.background !== matter.background ||
    prevProseSync.goal !== matter.goal
  ) {
    setPrevProseSync({
      editing: proseEditing,
      background: matter.background,
      goal: matter.goal
    })
    if (!proseEditing) setProseDraft({ background: matter.background, goal: matter.goal })
  }

  const cancelProse = (): void => {
    dropDraft()
    setProseDraft({ background: matter.background, goal: matter.goal })
    setProseEditing(false)
  }
  const saveProse = (): void => {
    if (saving || !proseDirty) return
    onSave(proseDraft, () => {
      dropDraft()
      setProseEditing(false)
    })
  }
  const onProseKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (isSubmitKey(event)) {
      event.preventDefault()
      saveProse()
    } else if (isEscapeKey(event)) {
      event.stopPropagation()
      if (proseDirty) event.currentTarget.blur()
      else cancelProse()
    }
  }

  return (
    <div className="space-y-6">
      {proseEditing ? (
        <div className="space-y-4">
          <div>
            <label
              htmlFor={`${fieldId}-background`}
              className="mb-1 block text-aux font-medium text-ink-fg-3"
            >
              {t('matters.state.backgroundLabel')}
            </label>
            <textarea
              autoFocus={focusOnEdit && !startEditing}
              id={`${fieldId}-background`}
              rows={4}
              value={proseDraft.background}
              onChange={(event) =>
                setProseDraft((draft) => ({ ...draft, background: event.target.value }))
              }
              onKeyDown={onProseKeyDown}
              placeholder={t('matters.state.backgroundPlaceholder')}
              className="w-full resize-y rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 px-3 py-2 text-body text-ink-fg outline-none transition-colors duration-fast ease-standard placeholder:text-ink-fg-3 focus-visible:border-coral/60 focus-visible:ring-2 focus-visible:ring-coral/70"
            />
          </div>
          <div>
            <label
              htmlFor={`${fieldId}-goal`}
              className="mb-1 block text-aux font-medium text-ink-fg-3"
            >
              {t('matters.state.goalLabel')}
            </label>
            <textarea
              autoFocus={startEditing}
              id={`${fieldId}-goal`}
              rows={3}
              value={proseDraft.goal}
              onChange={(event) =>
                setProseDraft((draft) => ({ ...draft, goal: event.target.value }))
              }
              onKeyDown={onProseKeyDown}
              placeholder={t('matters.state.goalPlaceholder')}
              className="w-full resize-y rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 px-3 py-2 text-body text-ink-fg outline-none transition-colors duration-fast ease-standard placeholder:text-ink-fg-3 focus-visible:border-coral/60 focus-visible:ring-2 focus-visible:ring-coral/70"
            />
          </div>
          <p className="text-aux text-ink-fg-2">{t('matters.state.markdownHint')}</p>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={cancelProse}
              className="rounded-[var(--r-ctl)] px-2.5 py-1.5 text-aux text-ink-fg-1 transition-colors duration-fast ease-standard hover:bg-ink-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
            >
              {t('matters.actions.cancel')}
            </button>
            <HoverTip text={t('matters.actions.save')} shortcut="mattersSubmit">
              <button
                type="button"
                disabled={saving || !proseDirty}
                onClick={saveProse}
                className="rounded-[var(--r-ctl)] bg-coral/100 px-3 py-1.5 text-aux font-medium text-accent-fg transition-[background-color,transform] duration-fast ease-standard hover:bg-coral-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70 active:scale-[0.96] disabled:opacity-50"
              >
                {t('matters.actions.save')}
              </button>
            </HoverTip>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {matter.background || matter.goal ? (
            (['background', 'goal'] as const).map((field) =>
              matter[field] ? (
                <section key={field}>
                  <h3 className="mb-1 text-aux text-ink-fg-3">
                    {t(`matters.state.${field}Label`)}
                  </h3>
                  <div className="[&_.mail-body]:text-body [&_.mail-body_p:last-child]:mb-0">
                    <TranslatedBody text={matter[field]} />
                  </div>
                </section>
              ) : null
            )
          ) : (
            <p className="text-body text-ink-fg-2">{t('matters.state.noDescription')}</p>
          )}
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="-ml-2.5"
            onClick={() => {
              setFocusOnEdit(true)
              setProseEditing(true)
            }}
          >
            {t('matters.actions.edit')}
          </Button>
        </div>
      )}
      {children}
    </div>
  )
}
