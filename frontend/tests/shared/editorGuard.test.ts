// @vitest-environment happy-dom

import { Editor } from '@tiptap/react'
import StarterKit from '@tiptap/starter-kit'
import { afterEach, describe, expect, test, vi } from 'vitest'

import { applyIfUnchanged, captureEditorDoc } from '@shared/components/email/compose/editorGuard'

let editor: Editor | null = null

function makeEditor(html = '<p>你好</p>'): Editor {
  editor = new Editor({ extensions: [StarterKit], content: html })
  return editor
}

afterEach(() => {
  editor?.destroy()
  editor = null
})

describe('applyIfUnchanged', () => {
  test('快照之后正文没动：执行回写', () => {
    const ed = makeEditor()
    const token = captureEditorDoc(ed)
    const onConflict = vi.fn()
    const ok = applyIfUnchanged(
      ed,
      token,
      () => ed.commands.setContent('<p>AI 改写后的正文</p>'),
      onConflict
    )
    expect(ok).toBe(true)
    expect(onConflict).not.toHaveBeenCalled()
    expect(ed.getText()).toBe('AI 改写后的正文')
  })

  test('等结果期间用户接着写了：不覆盖，改走 onConflict', () => {
    const ed = makeEditor()
    const token = captureEditorDoc(ed)
    ed.commands.insertContentAt(ed.state.doc.content.size - 1, '，再补一句')
    const apply = vi.fn()
    const onConflict = vi.fn()
    expect(applyIfUnchanged(ed, token, apply, onConflict)).toBe(false)
    expect(apply).not.toHaveBeenCalled()
    expect(onConflict).toHaveBeenCalledTimes(1)
    expect(ed.getText()).toBe('你好，再补一句')
  })

  test('只移动光标、没改正文不算改过', () => {
    const ed = makeEditor()
    const token = captureEditorDoc(ed)
    ed.commands.setTextSelection(1)
    const apply = vi.fn()
    expect(applyIfUnchanged(ed, token, apply, vi.fn())).toBe(true)
    expect(apply).toHaveBeenCalledTimes(1)
  })

  test('编辑器已经销毁：两者都不调', () => {
    const ed = makeEditor()
    const token = captureEditorDoc(ed)
    ed.destroy()
    const apply = vi.fn()
    const onConflict = vi.fn()
    expect(applyIfUnchanged(ed, token, apply, onConflict)).toBe(false)
    expect(apply).not.toHaveBeenCalled()
    expect(onConflict).not.toHaveBeenCalled()
  })
})
