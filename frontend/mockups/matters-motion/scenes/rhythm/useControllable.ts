// 受控与非受控二合一：传了 value 就以 value 为准，没传就用内部状态。两种情况下都会调用 onChange。

import { useCallback, useState } from 'react'

export function useControllable<T>(
  value: T | undefined,
  defaultValue: T,
  onChange?: (next: T) => void
): [T, (next: T) => void] {
  const [inner, setInner] = useState<T>(defaultValue)
  const controlled = value !== undefined
  const current = controlled ? value : inner
  const set = useCallback(
    (next: T): void => {
      if (!controlled) setInner(next)
      onChange?.(next)
    },
    [controlled, onChange]
  )
  return [current, set]
}
