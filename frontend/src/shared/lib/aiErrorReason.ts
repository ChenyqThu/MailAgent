// AI 调用失败时后端只存了一句原始报错（多是英文异常）。按关键词归成几类，各处用自己的话说明；
// 原文只进「技术详情」或「复制详情」。

export type AiErrorReason = 'timeout' | 'quota' | 'tooLong' | 'auth' | 'model' | 'notion' | 'other'

const AI_ERROR_PATTERNS: ReadonlyArray<readonly [AiErrorReason, RegExp]> = [
  ['notion', /notion_page_id|not synced to notion/i],
  ['auth', /\b401\b|\b403\b|unauthori[sz]ed|api[ _-]?key|authentication|permission denied/i],
  ['quota', /\b429\b|rate.?limit|quota|insufficient|credit|billing|balance/i],
  ['tooLong', /context.?length|too long|maximum.*tokens|token limit|max_tokens|\b413\b/i],
  ['timeout', /time(d)?.?out|deadline/i],
  [
    'model',
    /model.*(not found|does not exist|unavailable)|overloaded|\b5\d\d\b|upstream|unavailable/i
  ]
]

export function aiErrorReason(raw: string): AiErrorReason {
  return AI_ERROR_PATTERNS.find(([, re]) => re.test(raw))?.[0] ?? 'other'
}
