import { useState } from 'react'

export interface TaskTitleDraft {
  draft: string | null
  setDraft(draft: string | null): void
  start(): void
  save(): void
}

/** 标题就地编辑。`request` 变大一次就进编辑。 */
export function useTaskTitleDraft(
  title: string,
  busy: boolean,
  request: number,
  onRename: (title: string) => Promise<unknown>
): TaskTitleDraft {
  const [draft, setDraft] = useState<string | null>(null)
  const [prevRequest, setPrevRequest] = useState(request)
  if (prevRequest !== request) {
    setPrevRequest(request)
    if (request > prevRequest) setDraft(title)
  }
  const save = (): void => {
    const next = draft?.trim()
    if (busy) return
    if (!next || next === title) {
      setDraft(null)
      return
    }
    onRename(next).then(
      () => setDraft(null),
      () => undefined
    )
  }
  return { draft, setDraft, start: () => setDraft(title), save }
}
