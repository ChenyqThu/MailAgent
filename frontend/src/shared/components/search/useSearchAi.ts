// AI 回答：读邮件回答输入框里的问题，结果写进会话状态。

import { useCallback } from 'react'
import { useTranslation } from 'react-i18next'

import type { SearchHit } from '@shared/api/types'
import type { SearchMailItem, SearchSegment } from '@shared/api/types/search'
import { runGatewaySearchAgent } from '@shared/assistant/searchAgentClient'
import { aiSearchErrorCode } from '@shared/components/command/aiSearchError'
import { useMailApi } from '@shared/hooks/useMailApi'
import { parseSender } from '@shared/lib/mail_parse'
import { useMailbox } from '@shared/state/mailbox'
import { rememberSearch, type SearchSession } from '@shared/state/search-session'
import { toastSuccess } from '@shared/state/toast'

export function useSearchAi(session: SearchSession): () => Promise<void> {
  const { t } = useTranslation()
  const api = useMailApi()
  return useCallback(async () => {
    const { query, startAi, updateAi, setQuery } = session.getState()
    rememberSearch(session)
    const signal = startAi()
    try {
      const res = await runGatewaySearchAgent(api, {
        query: query.trim(),
        mailbox: useMailbox.getState().active || undefined,
        signal,
        onPhase: (phase, detail) => {
          const { ai } = session.getState()
          updateAi(signal, {
            status: 'running',
            phase,
            detail: detail ?? (ai.status === 'running' && ai.phase === phase ? ai.detail : null)
          })
        }
      })
      if (signal.aborted) return
      if (res.ok) {
        updateAi(signal, { status: 'done', summary: res.summary, hits: res.hits })
      } else if (res.fallbackDsl) {
        setQuery(res.fallbackDsl)
        toastSuccess(t('palette.ai.fellBack'))
      } else {
        updateAi(signal, { status: 'error', code: res.error?.code ?? '' })
      }
    } catch (err) {
      updateAi(signal, { status: 'error', code: aiSearchErrorCode(err) })
    }
  }, [api, session, t])
}

/** 后端的片段里命中词包在 `<mark>` 里，其余是纯文本。 */
function markedSegments(html: string | null | undefined): SearchSegment[] {
  return (html ?? '')
    .split(/<mark>(.*?)<\/mark>/s)
    .map((text, i) => (i % 2 ? { t: text, hit: true } : { t: text }))
    .filter((part) => part.t !== '')
}

/** AI 引用的邮件，用和搜索结果同样的行显示。 */
export function mailItemOf(hit: SearchHit): SearchMailItem {
  const { name, email } = parseSender(hit.sender)
  return {
    id: `mail:${hit.internal_id}`,
    kind: 'mail',
    who: name || email.split('@')[0] || hit.sender,
    who_hit: false,
    title: [{ t: hit.subject }],
    snippet: markedSegments(hit.snippet),
    matched: 'body',
    date: hit.date_received ?? null,
    ref: { internal_id: hit.internal_id, mailbox: hit.mailbox ?? null }
  }
}
