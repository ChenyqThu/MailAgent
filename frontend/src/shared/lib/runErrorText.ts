import type { TFunction } from 'i18next'

import { describeError } from './describeError'

/** 后台运行的错误（async_jobs.last_error / matter run error.code）→ 给人看的说明。错误码后面
 *  可能带说明（`E_WORKER_CRASH: 异常类名`），按开头的码匹配。
 *  runErrors 只收录运行特有的码；其余交给 describeError 的通用说法，错误码本身不进正文
 *  （调用方把原始码放在 title 里）。 */
export function runErrorText(raw: string, t: TFunction): string {
  const code = /^E_[A-Z0-9_]+/.exec(raw)?.[0] ?? raw
  if (code === 'E_SPEC_AGENT_INVALID') return t('agents.custom.runs.specInvalidHint')
  if (code === 'E_BUDGET_TASK') return t('assistant.task.end.reason.budgetTask')
  if (code === 'E_BUDGET_DAILY') return t('assistant.task.end.reason.budgetDaily')
  const key = code.startsWith('E_GATEWAY_HTTP_') ? 'E_GATEWAY_HTTP' : code
  const text = t(`runErrors.${key}`, { defaultValue: '' })
  if (text !== '') return text
  // generic / server 两句会让人去点「复制详情」，而调用处都是行内短标签、没有那个按钮。
  const { kind, message } = describeError({ code }, t)
  return kind === 'generic' || kind === 'server' ? t('runErrors.E_RUN_ERROR') : message
}

/** issue #78 — 「复制详情」的内容：错误码 + 原因原文（result_json.errorMessage）。原因缺失
 *  （老行 / 只有码）时就是码本身，与改动前一致。 */
export function runErrorDetails(run: {
  error?: string | null
  errorMessage?: string | null
}): string {
  const code = run.error ?? ''
  const message = run.errorMessage?.trim() ?? ''
  if (message === '') return code
  return code === '' ? message : `${code}\n${message}`
}
