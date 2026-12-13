// 就地编辑框（改名、改单个字段）：Enter 或失焦提交，Esc 还原成原值并失焦、不提交。
// 只用于就地编辑。撰写窗口、日历表单、事项「新增条目」弹窗、收件人 chip 输入框的 Esc 各有约定，不走这里。

import {
  useCallback,
  useRef,
  useState,
  type ChangeEvent,
  type FocusEvent,
  type KeyboardEvent
} from 'react'

type Field = HTMLInputElement | HTMLTextAreaElement

export interface InlineEditOptions<T extends string> {
  /** 当前保存着的值。没在编辑时外部改了它，草稿跟着变。 */
  value: T
  /** 只在值真的变了时调用。抛错或 reject 时草稿回到 value，失败提示由调用方给。 */
  onCommit(next: T): void | Promise<void>
  /** Esc 放弃，或者没改就结束编辑时调用。 */
  onCancel?(): void
}

export interface InlineEdit<T extends string> {
  draft: T
  setDraft(value: T): void
  inputProps: {
    value: T
    onChange(event: ChangeEvent<Field>): void
    onKeyDown(event: KeyboardEvent<Field>): void
    onBlur(event: FocusEvent<Field>): void
  }
}

export function useInlineEdit<T extends string = string>({
  value,
  onCommit,
  onCancel
}: InlineEditOptions<T>): InlineEdit<T> {
  const [draft, setDraft] = useState<T>(value)
  const [base, setBase] = useState<T>(value)
  // 正在由 Enter / Esc 主动失焦：结果已经处理过，失焦时不再处理一遍。
  const settledRef = useRef(false)

  if (base !== value) {
    setBase(value)
    if (draft === base) setDraft(value)
  }

  const finish = useCallback(() => {
    if (draft === value) {
      onCancel?.()
      return
    }
    const revert = (): void => setDraft(value)
    try {
      void Promise.resolve(onCommit(draft)).catch(revert)
    } catch {
      revert()
    }
  }, [draft, value, onCommit, onCancel])

  const onChange = useCallback((event: ChangeEvent<Field>) => setDraft(event.target.value as T), [])

  const onKeyDown = useCallback(
    (event: KeyboardEvent<Field>) => {
      if (event.nativeEvent.isComposing || event.keyCode === 229) return
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setDraft(value)
        onCancel?.()
        settledRef.current = true
        event.currentTarget.blur()
        settledRef.current = false
        return
      }
      if (event.key === 'Enter' && !event.shiftKey) {
        event.preventDefault()
        finish()
        settledRef.current = true
        event.currentTarget.blur()
        settledRef.current = false
      }
    },
    [value, onCancel, finish]
  )

  const onBlur = useCallback(() => {
    if (!settledRef.current) finish()
  }, [finish])

  return { draft, setDraft, inputProps: { value: draft, onChange, onKeyDown, onBlur } }
}
