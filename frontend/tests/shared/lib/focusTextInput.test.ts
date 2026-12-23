// @vitest-environment happy-dom

import { afterEach, describe, expect, test, vi } from 'vitest'

import { focusTextInput } from '@shared/lib/focusTextInput'

import { caretOffset, mountLexicalEditor, placeCaret } from '../../helpers/lexicalEditor'

afterEach(() => {
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

describe('focusTextInput', () => {
  test('有草稿、还没点进去过：光标放到末尾，焦点当场就在输入框里', () => {
    const { editor, root } = mountLexicalEditor('先写一半')
    focusTextInput(root)
    expect(document.activeElement).toBe(root)
    expect(caretOffset(editor)).toBe(4)
  })

  test('离开前光标在中间：回来还在那里', () => {
    const { editor, root } = mountLexicalEditor('先写一半')
    placeCaret(editor, 2)
    root.blur()
    focusTextInput(root)
    expect(document.activeElement).toBe(root)
    expect(caretOffset(editor)).toBe(2)
  })

  test('普通输入框照常用原生 focus，选项原样传下去', () => {
    const input = document.createElement('textarea')
    document.body.append(input)
    const focus = vi.spyOn(input, 'focus')
    focusTextInput(input, { preventScroll: true })
    expect(focus).toHaveBeenCalledWith({ preventScroll: true })
    expect(document.activeElement).toBe(input)
  })
})
