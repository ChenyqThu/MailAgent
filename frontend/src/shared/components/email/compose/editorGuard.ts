// 异步回写编辑器的守卫：发起 AI 改写、重新起草这类请求前记下正文，结果回来时正文被用户改过就不覆盖，
// 交给 onConflict（提示「替换正文」「插到末尾」，或只提示一句）。
// 斜杠菜单、签名、粘贴图片这类同步插入不经过这里。

import type { Editor } from '@tiptap/react'

declare const tokenBrand: unique symbol

/** 发起请求时的正文快照。只用来和之后的正文比较是不是同一份。 */
export type EditorDocToken = { readonly [tokenBrand]: true }

export function captureEditorDoc(editor: Editor): EditorDocToken {
  // ProseMirror 的文档不可变：任何改动都会换一个新对象，比引用就够了。
  return editor.state.doc as unknown as EditorDocToken
}

/**
 * 正文还是快照那一份就执行 apply，返回 true；被改过就调 onConflict，返回 false。
 * 编辑器已经销毁时两者都不调，返回 false。
 */
export function applyIfUnchanged(
  editor: Editor,
  token: EditorDocToken,
  apply: () => void,
  onConflict: () => void
): boolean {
  if (editor.isDestroyed) return false
  if ((editor.state.doc as unknown) !== token) {
    onConflict()
    return false
  }
  apply()
  return true
}
