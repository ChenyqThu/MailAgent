// 保存前的校验错误：显示在出错的字段下面，并把它滚到视口中间、聚焦，方便直接改。
import { useEffect, useId, useState } from 'react'

export interface FieldError<F extends string> {
  /** 给 `Field` / `SettingRow` 用：`<Field {...fieldError.props('title')}>`。 */
  props(field: F): { id: string; error: string | undefined }
  show(field: F, message: string): void
  clear(): void
}

export function useFieldError<F extends string>(): FieldError<F> {
  const prefix = useId()
  const [current, setCurrent] = useState<{ field: F; message: string } | null>(null)

  useEffect(() => {
    if (!current) return
    const node = document.getElementById(`${prefix}${current.field}`)
    node?.scrollIntoView({ block: 'center' })
    node
      ?.querySelector<HTMLElement>(
        'input:not(:disabled), textarea:not(:disabled), button:not(:disabled)'
      )
      ?.focus({ preventScroll: true })
  }, [prefix, current])

  return {
    props: (field) => ({
      id: `${prefix}${field}`,
      error: current?.field === field ? current.message : undefined
    }),
    show: (field, message) => setCurrent({ field, message }),
    clear: () => setCurrent(null)
  }
}
