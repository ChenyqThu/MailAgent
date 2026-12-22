// 完成标志：全都做到就可以把事项标为完成。在标题下原地展开，勾选、添加、删除。

import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, Trash2, X } from 'lucide-react'

import type { MatterGoalCheck } from '@shared/api/types/matter'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { Input } from '@shared/components/ui/input'

import { MatterCheckRow } from '../MatterCheckRow'
import { isEnterKey, isEscapeKey } from '../matterKeys'

export function MatterGoalChecks({
  goalChecks,
  saving,
  onAdd,
  onToggle,
  onRemove
}: {
  goalChecks: readonly MatterGoalCheck[]
  /** 新加的一条正在保存：锁新增输入框，勾选和删除也先等它存好。 */
  saving: boolean
  /** 存好后才收起输入框（失败时写的字还在）。 */
  onAdd(goalChecks: MatterGoalCheck[], onSaved: () => void): void
  /** 勾选或取消勾选：界面先变，失败回滚。 */
  onToggle(goalChecks: MatterGoalCheck[]): void
  /** 入参是删掉之后剩下的完成标志。 */
  onRemove(remaining: MatterGoalCheck[]): void
}): React.ReactElement {
  const { t } = useTranslation()
  const [adding, setAdding] = useState(goalChecks.length === 0)
  const [draft, setDraft] = useState('')

  const save = (): void => {
    const text = draft.trim()
    if (!text) {
      setDraft('')
      setAdding(false)
      return
    }
    onAdd([...goalChecks, { t: text, done: false }], () => {
      setDraft('')
      setAdding(false)
    })
  }

  return (
    <div>
      {goalChecks.length > 0 ? (
        <ul className="-mx-2">
          {goalChecks.map((check, index) => (
            <MatterCheckRow
              key={`${index}-${check.t}`}
              done={check.done}
              text={check.t}
              // 新加的那条还没存好时，勾选和删除带的整份清单里没有它，会把它覆盖掉。
              disabled={saving}
              onToggle={() =>
                onToggle(
                  goalChecks.map((entry, at) =>
                    at === index ? { ...entry, done: !check.done } : entry
                  )
                )
              }
              action={
                <HoverTip asChild text={t('matters.state.goalCheckRemove')}>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => onRemove(goalChecks.filter((_, at) => at !== index))}
                    aria-label={t('matters.state.goalCheckRemove')}
                    className="shrink-0 rounded-[var(--r-ctl)] p-1.5 text-ink-fg-3 transition-colors duration-fast ease-standard hover:bg-ink-3 hover:text-fail focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70 disabled:opacity-40"
                  >
                    <Trash2 size={12} />
                  </button>
                </HoverTip>
              }
            />
          ))}
        </ul>
      ) : null}
      {adding ? (
        <div className="flex items-center gap-1.5">
          <Input
            autoFocus
            value={draft}
            disabled={saving}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (isEnterKey(event)) save()
              if (isEscapeKey(event)) {
                event.stopPropagation()
                setDraft('')
                setAdding(false)
              }
            }}
            placeholder={t('matters.state.goalCheckPlaceholder')}
            aria-label={t('matters.state.goalChecks')}
            className="h-8 flex-1 px-2 text-body"
          />
          <HoverTip asChild text={t('matters.actions.save')}>
            <button
              type="button"
              disabled={saving || !draft.trim()}
              onClick={save}
              aria-label={t('matters.actions.save')}
              className="rounded-[var(--r-ctl)] p-1.5 text-ok transition-colors duration-fast ease-standard hover:bg-ink-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70 disabled:opacity-50"
            >
              <Check size={13} />
            </button>
          </HoverTip>
          <button
            type="button"
            onClick={() => {
              setDraft('')
              setAdding(false)
            }}
            aria-label={t('matters.actions.cancel')}
            className="rounded-[var(--r-ctl)] p-1.5 text-ink-fg-2 transition-colors duration-fast ease-standard hover:bg-ink-3 hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
          >
            <X size={13} />
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setAdding(true)}
          className="-ml-2 inline-flex h-7 items-center rounded-[var(--r-ctl)] px-2 text-meta text-ink-fg-2 transition-colors duration-fast ease-standard hover:bg-ink-fg/[0.06] hover:text-ink-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-coral/70"
        >
          {t('matters.state.goalCheckAdd')}
        </button>
      )}
      {goalChecks.length > 0 && goalChecks.every((check) => check.done) ? (
        <p className="mt-1 text-meta text-ok">{t('matters.state.goalChecksAllDone')}</p>
      ) : null}
    </div>
  )
}
