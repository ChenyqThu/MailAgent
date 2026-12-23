import { useEffect, useMemo, useRef, useState } from 'react'
import { useAui } from '@assistant-ui/react'
import { useQueryClient } from '@tanstack/react-query'
import { Pencil, Send, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import type { QueuedInput } from '@shared/api/types'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { deferCommit, offerUndo, useDeferredHidden } from '@shared/lib/deferredCommit'
import { focusTextInput } from '@shared/lib/focusTextInput'
import { qk } from '@shared/lib/queryKeys'
import { toastFailure } from '@shared/lib/toastFailure'
import { toastError, useToastStore } from '@shared/state/toast'
import {
  copyQueuedTextAction,
  useQueuedInputRows
} from '@shared/assistant/runtime/useQueuedInputRows'

import { useChatComposerControls } from './composerControlsContext'

const QUEUED_INPUT_HIDE_SCOPE = 'chat-queued-input'
const ACTION_BTN =
  'rounded p-1 text-ink-fg-2 hover:bg-ink-3 disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent'

/** Queued (not yet sent) follow-ups, rendered at the END of the message stream as user bubbles in a
 *  waiting state (task 09-02). Not real message rows — the dispatcher still merges them into one
 *  `<queued_followups>` envelope; once that envelope persists, the rows are `sent` and drop out of
 *  the list. `dispatchedRowIds` closes the reload window in between (messages reloaded before the
 *  queue refetched → the same text would show twice). "Insert now" stops the current run and sends
 *  exactly this row (`POST /api/ai/queued-input/interrupt`); it is disabled while an approval is
 *  pending — there is no run to abort, and queued text never stands in for a decision. */
export function QueuedInputBar({
  enabled,
  gatewayBaseUrl,
  sessionId,
  approvalPendingExists,
  dispatchedRowIds
}: {
  enabled: boolean
  gatewayBaseUrl: string | null
  sessionId: number | null
  approvalPendingExists: boolean
  /** Row ids already carried by a persisted `<queued_followups>` message (metadata rowIds). */
  dispatchedRowIds?: ReadonlySet<number>
}): React.JSX.Element | null {
  const { t } = useTranslation()
  const aui = useAui()
  const queryClient = useQueryClient()
  const queryKey = useMemo(() => qk.chat.queuedInput(sessionId), [sessionId])
  const { rows } = useQueuedInputRows({ enabled, gatewayBaseUrl, sessionId })

  const controls = useChatComposerControls()
  const hidden = useDeferredHidden(QUEUED_INPUT_HIDE_SCOPE)
  const [busyIds, setBusyIds] = useState<ReadonlySet<number>>(new Set())
  // 眼前显示的是哪个对话；卸载后为 undefined。
  const shownSessionRef = useRef<number | null | undefined>(undefined)
  useEffect(() => {
    shownSessionRef.current = sessionId
    return () => {
      shownSessionRef.current = undefined
    }
  }, [sessionId])

  const post = async (path: 'cancel' | 'send' | 'interrupt', id: number): Promise<void> => {
    const response = await fetch(`${gatewayBaseUrl}/api/ai/queued-input/${path}`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
      // 删除待确认消息的取消可能在关窗时才发。
      keepalive: true
    })
    if (!response.ok) {
      throw Object.assign(new Error(`queued-input/${path} failed`), {
        httpStatus: response.status
      })
    }
  }

  const reportFailure = (error: unknown): void => {
    // 409 = 这一行已经被取走发送了，重试也没用。
    if ((error as { httpStatus?: number }).httpStatus === 409) {
      toastError(t('chat.queuedInput.alreadySending'))
    } else {
      toastFailure({ title: t('chat.queuedInput.actionFailed'), error, t })
    }
  }

  /** 这一行的按钮在请求和随后的重新拉取期间禁用。失败时提示并返回 false。 */
  const run = async (path: 'cancel' | 'send' | 'interrupt', id: number): Promise<boolean> => {
    setBusyIds((cur) => new Set(cur).add(id))
    let ok = true
    try {
      await post(path, id)
      if (path === 'cancel') {
        queryClient.setQueryData<QueuedInput[]>(queryKey, (old) => old?.filter((r) => r.id !== id))
      }
    } catch (error) {
      ok = false
      reportFailure(error)
    }
    void queryClient.invalidateQueries({ queryKey }).finally(() => {
      setBusyIds((cur) => new Set([...cur].filter((busy) => busy !== id)))
    })
    // The interrupt run starts server-side (loopback) — re-probe /run/active the same way the
    // turn-persisted handler does so the background-run placeholder shows without waiting for
    // the poll. Prefix key: every nonce'd instance.
    if (ok && path === 'interrupt') {
      void queryClient.invalidateQueries({
        queryKey: qk.aiGateway.runActive(gatewayBaseUrl, sessionId, 0).slice(0, 4)
      })
    }
    return ok
  }

  const onEdit = async (item: QueuedInput, input: HTMLElement | null): Promise<void> => {
    // 取消成功之后才放文字：先放的话，取消失败时同一句话会既在输入框又在队列里，发出两次。
    if (!(await run('cancel', item.id))) return
    if (shownSessionRef.current !== sessionId) {
      // 等待期间换了对话：不能写进别的对话的输入框，又已经从队列里拿掉了，交给用户复制。
      useToastStore.getState().push({
        variant: 'info',
        title: t('chat.queuedInput.takenOut'),
        detail: item.content,
        ttlMs: 0,
        action: copyQueuedTextAction(t, item.content)
      })
      return
    }
    const current = aui.composer.getState().text
    focusTextInput(input)
    aui.composer.setText(
      current.trim() === '' ? item.content : `${current.trimEnd()}\n\n${item.content}`
    )
  }

  const onDelete = async (item: QueuedInput): Promise<void> => {
    const title = t('chat.queuedInput.deleted')
    if (item.status === 'restored') {
      // 待确认的这条不会自己发出去，可以等撤销窗口过了再取消。重新入队则会立刻发出。
      deferCommit({
        title,
        hide: { scope: QUEUED_INPUT_HIDE_SCOPE, ids: [item.id] },
        commit: async () => {
          await post('cancel', item.id)
          await queryClient.invalidateQueries({ queryKey })
        },
        onError: reportFailure
      })
      return
    }
    // 排队中的随时会被取走，必须立刻取消；撤销 = 重新排到这个对话的队尾。
    const enqueue = controls?.onEnqueueQueuedInput
    if (!(await run('cancel', item.id)) || enqueue === undefined) return
    offerUndo({
      title,
      detail: t('chat.queuedInput.deletedUndoHint'),
      undo: async () => {
        if ((await enqueue(item.content)) === false) throw new Error('enqueue failed')
      },
      // 入队失败的提示由 onEnqueueQueuedInput 自己弹，带「复制原文」。
      onUndoError: () => {}
    })
  }

  const items = rows.filter(
    (item) => !dispatchedRowIds?.has(item.id) && !hidden.has(String(item.id))
  )
  if (!enabled || items.length === 0) return null

  const statusText = (item: QueuedInput): string => {
    if (item.status === 'claimed') return t('chat.queuedInput.claimed')
    if (item.status === 'restored') return t('chat.queuedInput.restored')
    if (approvalPendingExists) return t('chat.queuedInput.afterApproval')
    return t('chat.queuedInput.queued')
  }

  return (
    <div className="flex w-full flex-col" data-testid="queued-input-bar">
      {items.map((item) => {
        const editable = item.status === 'queued' || item.status === 'restored'
        const busy = busyIds.has(item.id)
        const interruptButton = (
          <button
            type="button"
            disabled={approvalPendingExists || busy}
            onClick={() => void run('interrupt', item.id)}
            className="rounded-[var(--r-tag)] px-1.5 py-0.5 text-ink-fg-1 hover:bg-ink-4 hover:text-ink-fg disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:bg-transparent"
          >
            {t('chat.queuedInput.interrupt')}
          </button>
        )
        return (
          <div key={item.id} className="mb-4 flex w-full flex-col items-end">
            {/* Same bubble as message.tsx UserMessage — the row IS the user's message, just not sent yet. */}
            <div className="max-w-[74%] rounded-[var(--r-card)] bg-ink-fg/[0.07] px-3 py-2 text-body leading-relaxed text-ink-fg-2 [overflow-wrap:anywhere]">
              <p className="whitespace-pre-wrap">{item.content}</p>
            </div>
            <div className="mt-1 flex items-center gap-1 text-aux text-ink-fg-3">
              <span className="mr-1">{statusText(item)}</span>
              {editable &&
                (approvalPendingExists ? (
                  <HoverTip text={t('chat.queuedInput.interruptBlocked')}>
                    {interruptButton}
                  </HoverTip>
                ) : (
                  interruptButton
                ))}
              {editable && (
                <HoverTip text={t('chat.queuedInput.edit')}>
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={t('chat.queuedInput.edit')}
                    onClick={(e) =>
                      void onEdit(
                        item,
                        e.currentTarget
                          .closest('[data-chat-thread]')
                          ?.querySelector<HTMLElement>('[contenteditable="true"]') ?? null
                      )
                    }
                    className={ACTION_BTN}
                  >
                    <Pencil size={13} />
                  </button>
                </HoverTip>
              )}
              {item.status === 'restored' && (
                <HoverTip text={t('chat.queuedInput.send')}>
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={t('chat.queuedInput.send')}
                    onClick={() => void run('send', item.id)}
                    className={ACTION_BTN}
                  >
                    <Send size={13} />
                  </button>
                </HoverTip>
              )}
              {editable && (
                <HoverTip text={t('chat.queuedInput.delete')}>
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={t('chat.queuedInput.delete')}
                    onClick={() => void onDelete(item)}
                    className={ACTION_BTN}
                  >
                    <Trash2 size={13} />
                  </button>
                </HoverTip>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}
