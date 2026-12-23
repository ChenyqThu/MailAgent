// 把焦点放回文字输入框，光标留在草稿的末尾（或离开时的位置）。
//
// 浏览器原生的 focus() 会把 contenteditable 的光标放到开头，Lexical 输入框要用编辑器自己的
// focus()。编辑器从 DOM 上取，和 lexical 的 getNearestEditorFromDOMNode 读的是同一个字段；这里
// 不直接引它，因为顶栏的「问 AI」也用这个函数，会把整个 lexical 带进首屏。

import type { LexicalEditor } from 'lexical'

export function focusTextInput(
  input: HTMLElement | null | undefined,
  options?: Pick<FocusOptions, 'preventScroll'>
): void {
  if (!input) return
  const editor = (input as { __lexicalEditor?: LexicalEditor | null }).__lexicalEditor
  if (!editor) {
    input.focus(options)
    return
  }
  // discrete：焦点当场就到位，和原生 focus() 一样，后面紧接着写入的文字才看得见光标。
  // Lexical 聚焦时不滚动页面，但会把光标滚进视野，要保持不动时另外说明。
  editor.update(() => editor.focus(), {
    discrete: true,
    tag: options?.preventScroll === true ? 'skip-scroll-into-view' : undefined
  })
  // 编辑器里还没有任何段落时，它的 focus() 什么都不做。
  if (!input.contains(document.activeElement)) input.focus({ preventScroll: true })
}
