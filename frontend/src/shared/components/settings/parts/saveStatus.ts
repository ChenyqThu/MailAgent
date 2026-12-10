import * as React from 'react'

export type SaveStatus = 'idle' | 'saving' | 'saved' | 'failed'

const SAVED_VISIBLE_MS = 1500

/** 保存状态。`saved` 显示 1.5 秒后自动回到 `idle`，`failed` 留到下一次保存或编辑。 */
export function useSaveStatus(): [SaveStatus, (next: SaveStatus) => void] {
  const [status, setStatus] = React.useState<SaveStatus>('idle')
  React.useEffect(() => {
    if (status !== 'saved') return
    const id = setTimeout(() => setStatus('idle'), SAVED_VISIBLE_MS)
    return () => clearTimeout(id)
  }, [status])
  return [status, setStatus]
}
