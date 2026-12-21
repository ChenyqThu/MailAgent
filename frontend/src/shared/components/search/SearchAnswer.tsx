// 「AI 回答」标签里的文字部分：进行中、结论、出错。引用的邮件由外面按普通结果行显示。

import { useTranslation } from 'react-i18next'

import { describeAiSearchError } from '@shared/components/command/aiSearchError'
import type { SearchAi } from '@shared/state/search-session'

export function SearchAnswer({
  ai,
  onRetry,
  onOpenSettings
}: {
  ai: SearchAi
  onRetry(): void
  onOpenSettings(): void
}): React.ReactElement {
  const { t } = useTranslation()
  const error = ai.status === 'error' ? describeAiSearchError(ai.code, t) : null
  const lines =
    ai.status !== 'done'
      ? []
      : (ai.summary ?? '')
          .split(/\n+/)
          .map((line) => line.trim())
          .filter(Boolean)
  return (
    <div className="px-3 pb-2 pt-4 text-body leading-[23px]" aria-live="polite">
      {ai.status === 'running' && (
        <span className="sx-think">{ai.detail ?? t(`search.ai.${ai.phase}`)}</span>
      )}
      {lines.map((line, i) => (
        <p key={i} className={i === 0 ? 'sx-answer text-ink-fg' : 'sx-answer mt-1 text-ink-fg-1'}>
          {line}
        </p>
      ))}
      {ai.status === 'done' && lines.length === 0 && ai.hits.length === 0 && (
        <p className="text-ink-fg-2">{t('search.ai.none')}</p>
      )}
      {error && (
        <p className="text-ink-fg-2">
          {error.text}
          {error.action && (
            <button
              type="button"
              onClick={error.action === 'settings' ? onOpenSettings : onRetry}
              className="ml-3 text-ink-fg hover:underline"
            >
              {t(error.action === 'settings' ? 'palette.ai.goSettings' : 'common.retry')}
            </button>
          )}
        </p>
      )}
    </div>
  )
}
