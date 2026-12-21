// 「今天」页的快速添加面板（阶段 2 契约 10.6、10.7）：内联在牌堆上方，不是弹窗，不认领页面键盘。
//
// ⌘↩ 和 Esc 只在输入框里生效。焦点在输入框里时牌堆和「今天」的单键都不响应：牌堆的键按区域
// 限定（面板不在牌堆的区域里），「今天」的单键由 useShortcut 的输入框让路规则跳过。
// 面板展开时焦点进输入框（用户点了按钮）；结果到达时焦点留在原处。

import { useEffect, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { AnimatePresence, motion } from 'motion/react'
import { useTranslation } from 'react-i18next'

import { quickAdd, type QuickAddData } from '@shared/api/assistant'
import { isEscapeKey, isSubmitKey } from '@shared/components/matters/matterKeys'
import { Button } from '@shared/components/ui/button'
import { useKeymapPresence } from '@shared/hooks/useKeymapShortcut'
import { useReducedMotion } from '@shared/hooks/useReducedMotion'
import { qk } from '@shared/lib/queryKeys'
import { MOTION_TOKENS } from '@shared/lib/motion-tokens'
import { toastFailure } from '@shared/lib/toastFailure'

import { QuickAddResult } from './QuickAddResult'
import { QUICK_ADD_PANEL_ID, QUICK_ADD_TOGGLE_SELECTOR, useQuickAdd } from './quickAddStore'

/** 同接口的上限（契约 9.4）：超出的字打不进去，不会撞 400 */
const TEXT_MAX_CHARS = 4000
const PANEL_SPRING = { type: 'spring', ...MOTION_TOKENS.panel } as const

/** alwaysOpen：托盘弹窗里面板常开，不依赖「今天」页的开合状态 */
export function QuickAddPanel({
  alwaysOpen = false
}: {
  alwaysOpen?: boolean
}): React.ReactElement {
  const open = useQuickAdd((s) => s.open) || alwaysOpen
  const reduceMotion = useReducedMotion()
  return (
    <AnimatePresence initial={false}>
      {open && (
        <motion.div
          key="quick-add"
          id={QUICK_ADD_PANEL_ID}
          data-testid="quick-add-panel"
          initial={reduceMotion ? false : { opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          exit={reduceMotion ? { opacity: 0, transition: { duration: 0 } } : { opacity: 0, y: -6 }}
          transition={reduceMotion ? { duration: 0 } : PANEL_SPRING}
          className="mb-3 rounded-[var(--r-ctl)] border border-ink-border bg-ink-1 p-3"
        >
          <QuickAddForm />
        </motion.div>
      )}
    </AnimatePresence>
  )
}

function closePanel(): void {
  useQuickAdd.getState().close()
  document.querySelector<HTMLElement>(QUICK_ADD_TOGGLE_SELECTOR)?.focus()
}

function QuickAddForm(): React.ReactElement {
  const { t } = useTranslation()
  const client = useQueryClient()
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const [text, setText] = useState('')
  // 每次提交换一个序号：结果区按它重新挂载，上一次的「已开始」不带到这一次
  const [result, setResult] = useState<{ seq: number; data: QuickAddData } | null>(null)
  useKeymapPresence(['mattersSubmit'])

  useEffect(() => {
    if (useQuickAdd.getState().takeFocusRequest()) inputRef.current?.focus()
  }, [])

  const mutation = useMutation({
    mutationFn: quickAdd,
    onSuccess: (data) => {
      setText('')
      setResult((prev) => ({ seq: (prev?.seq ?? 0) + 1, data }))
      // 没处理的建议留在牌堆里，牌堆马上就要看到它们
      void client.invalidateQueries({ queryKey: qk.decisions.all() })
    },
    onError: (error) => toastFailure({ title: t('assistant.quickAdd.failed'), error, t })
  })
  const canSubmit = text.trim() !== '' && !mutation.isPending
  const submit = (): void => {
    if (canSubmit) mutation.mutate(text)
  }

  return (
    <>
      <textarea
        ref={inputRef}
        rows={3}
        value={text}
        maxLength={TEXT_MAX_CHARS}
        readOnly={mutation.isPending}
        aria-label={t('assistant.quickAdd.inputLabel')}
        placeholder={t('assistant.quickAdd.placeholder')}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (isSubmitKey(event)) {
            event.preventDefault()
            event.stopPropagation()
            submit()
          } else if (isEscapeKey(event)) {
            event.preventDefault()
            event.stopPropagation()
            closePanel()
          }
        }}
        className="w-full resize-y rounded-[var(--r-ctl)] border border-ink-border bg-ink-2 px-3 py-2 text-body text-ink-fg outline-none transition-colors duration-fast ease-standard placeholder:text-ink-fg-3 read-only:opacity-60 focus-visible:border-coral/60 focus-visible:ring-2 focus-visible:ring-coral/70"
      />
      <div className="mt-2 flex justify-end">
        <Button
          type="button"
          size="sm"
          disabled={text.trim() === ''}
          pending={mutation.isPending}
          pendingLabel={t('assistant.quickAdd.submitting')}
          onClick={submit}
        >
          {t('assistant.quickAdd.submit')}
        </Button>
      </div>
      {result !== null && (
        <QuickAddResult key={result.seq} data={result.data} onDone={closePanel} />
      )}
    </>
  )
}
