// 资料库搜索结果的公用叶子：资料库页、文件选择弹窗、事项关联弹窗共用。纯函数加常量，
// 不 import 组件、不 import store。
//
// 资料库搜索是纯关键词，没有邮件那样的字段语法（`from:` / `in:`）：界面文案不许暗示有。

import type { LibrarySearchHit } from '@shared/api/types/library'

/** 事项关联弹窗一次取多少条。 */
export const LIBRARY_MAX_HITS = 8

/** 服务端 warning 码 → i18n key。
 *
 *  🔴 `warnings` 是**复数数组**（`LibrarySearchResponse.warnings`），调用方逐条渲染，
 *  不要只取 `[0]`。P2 服务端只发一种码（`cjk_too_short:<字>`，中文 1 个字整串既进不了
 *  trigram 也不该退化成全表 LIKE），但形状是数组，UI 就按数组做。 */
export function libraryWarningLabelKey(code: string): string {
  return code.split(':')[0] === 'cjk_too_short'
    ? 'library.search.tooShort'
    : 'library.search.warnGeneric'
}

/** snippet 的一段：`hit` 为 true 的段是服务端标出来的命中处。 */
export interface LibrarySnippetSegment {
  text: string
  hit: boolean
}

/**
 * FTS5 snippet 的命中标记 → 可渲染的分段。
 *
 * 🔴 资料库的 `snippet()` 用的是 `[` / `]` 一对**字面括号**，不是 `<mark>`（见
 * `src/library/repository.py::search`）—— 所以不能走
 * 「DOMPurify + dangerouslySetInnerHTML」。切成段之后按 React 节点渲染，正文
 * 一个字符都不进 innerHTML，也就不需要消毒。
 *
 * 落单的 `[`（正文自带、没有配对的 `]`）连同其后的文本一起当普通文本，不吞字符。
 * 2 字 LIKE 那条腿的 snippet 本来就没有标记，会原样返回单独一段 `hit:false`。
 */
export function parseLibrarySnippet(snippet: string | null | undefined): LibrarySnippetSegment[] {
  const raw = snippet ?? ''
  if (raw.length === 0) return []
  const out: LibrarySnippetSegment[] = []
  let cursor = 0
  while (cursor < raw.length) {
    const open = raw.indexOf('[', cursor)
    const close = open < 0 ? -1 : raw.indexOf(']', open + 1)
    if (open < 0 || close < 0) {
      out.push({ text: raw.slice(cursor), hit: false })
      break
    }
    if (open > cursor) out.push({ text: raw.slice(cursor, open), hit: false })
    const inner = raw.slice(open + 1, close)
    if (inner.length > 0) out.push({ text: inner, hit: true })
    cursor = close + 1
  }
  return out
}

/** 投影行（邮件附件）不在 `library_file` 里，`GET /library/search` 只在带 `include_attachments`
 *  时返回它们（只有资料库页自己的搜索带，结果面按 `refOf` 打开）。这里给按 id 寻址的入口
 *  （事项关联、选择器）滤掉 `id === null`：没有 id 就没有深链去处。 */
export function libraryAddressableHits(
  hits: readonly LibrarySearchHit[]
): Array<LibrarySearchHit & { id: number }> {
  return hits.filter((hit): hit is LibrarySearchHit & { id: number } => hit.id !== null)
}
