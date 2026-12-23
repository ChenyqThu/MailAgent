// 真的 Lexical 编辑器，用来看焦点回到输入框时光标落在哪里。happy-dom 不模拟原生 focus() 对
// contenteditable 选区的影响，所以看编辑器自己记的选区：没有经过它的 focus()，选区就是空的。

import {
  $createParagraphNode,
  $createTextNode,
  $getRoot,
  $getSelection,
  $isRangeSelection,
  $setSelection,
  createEditor,
  type LexicalEditor
} from 'lexical'

/** 往 `parent` 里放一个写着 `text`、还没点进去过的输入框。 */
export function mountLexicalEditor(
  text: string,
  parent: HTMLElement = document.body
): { editor: LexicalEditor; root: HTMLElement } {
  const root = document.createElement('div')
  root.contentEditable = 'true'
  root.tabIndex = 0
  parent.append(root)
  const editor = createEditor({
    onError: (error) => {
      throw error
    }
  })
  editor.setRootElement(root)
  editor.update(
    () => {
      $getRoot().clear().append($createParagraphNode().append($createTextNode(text)))
      $setSelection(null)
    },
    { discrete: true }
  )
  return { editor, root }
}

export function placeCaret(editor: LexicalEditor, offset: number): void {
  editor.update(() => void $getRoot().getAllTextNodes()[0]!.select(offset, offset), {
    discrete: true
  })
}

/** 光标在第几个字之后；没有光标时是 null。 */
export function caretOffset(editor: LexicalEditor): number | null {
  return editor.getEditorState().read(() => {
    const selection = $getSelection()
    return $isRangeSelection(selection) && selection.isCollapsed() ? selection.anchor.offset : null
  })
}
