// @vitest-environment happy-dom
//
// 设置表单的草稿：卸载后保留、服务器值更新时怎么合并、保存期间继续编辑。
import { afterEach, describe, expect, test } from 'vitest'
import { act, cleanup, renderHook } from '@testing-library/react'

import {
  clearSettingsDraft,
  useHasUnsaved,
  useSettingsForm,
  type SettingsForm
} from '../../src/shared/components/agents/settings/settingsDraft'

interface V {
  title: string
  model: string
  doc: string | undefined
}
const A: V = { title: 'a', model: 'm', doc: 'd' }

function open(server: V = A): {
  form: () => SettingsForm<V>
  server: (next: V) => void
  close: () => void
} {
  const hook = renderHook(({ value }) => useSettingsForm<V>('k', value), {
    initialProps: { value: server }
  })
  return {
    form: () => hook.result.current,
    server: (value) => hook.rerender({ value }),
    close: hook.unmount
  }
}
const edit = (form: SettingsForm<V>, patch: Partial<V>): void => act(() => form.set(patch))
const unsaved = (): boolean => renderHook(() => useHasUnsaved('k')).result.current

afterEach(() => {
  cleanup()
  clearSettingsDraft('k')
})

describe('打开着的表单', () => {
  test('没改过的字段跟随服务器新值，改过的保留', () => {
    const page = open()
    edit(page.form(), { title: 'mine' })
    page.server({ ...A, title: 'theirs', model: 'm2' })
    expect(page.form().values).toEqual({ title: 'mine', model: 'm2', doc: 'd' })
    expect(page.form().dirty).toEqual({ title: true, model: false, doc: false })
  })

  test('改回原值就不算未保存', () => {
    const page = open()
    edit(page.form(), { title: 'mine' })
    expect(unsaved()).toBe(true)
    edit(page.form(), { title: 'a' })
    expect(page.form().isDirty).toBe(false)
    expect(unsaved()).toBe(false)
  })

  test('保存期间继续改的内容仍算未保存', () => {
    const page = open()
    edit(page.form(), { title: 'saving' })
    const saving = page.form()
    edit(page.form(), { title: 'saving more' })
    page.server({ ...A, title: 'saving' })
    act(() => saving.markSaved({ title: 'saving' }))
    expect(page.form().values.title).toBe('saving more')
    expect(page.form().isDirty).toBe(true)
  })

  test('还没加载到的字段加载后直接显示', () => {
    const page = open({ ...A, doc: undefined })
    edit(page.form(), { title: 'mine' })
    page.server(A)
    expect(page.form().values).toEqual({ ...A, title: 'mine' })
    expect(page.form().dirty.doc).toBe(false)
  })
})

describe('保存之后', () => {
  test('来源还没重读时再改再放弃，回到刚存下的值，而不是保存前的旧值', () => {
    const page = open()
    edit(page.form(), { doc: 'saved' })
    act(() => page.form().markSaved({ doc: 'saved' }))
    edit(page.form(), { doc: 'more' })
    act(() => page.form().discard())
    expect(page.form().values.doc).toBe('saved')
    expect(page.form().isDirty).toBe(false)
    expect(unsaved()).toBe(false)
  })
})

describe('离开再回来', () => {
  test('恢复草稿并提示；放弃后回到已保存的值', () => {
    const first = open()
    edit(first.form(), { title: 'mine' })
    first.close()
    const again = open()
    expect(again.form().values.title).toBe('mine')
    expect(again.form().notice).toBe('restored')
    act(() => again.form().discard())
    expect(again.form().values).toEqual(A)
    expect(again.form().notice).toBeNull()
    expect(unsaved()).toBe(false)
  })

  test('没改过就不留草稿', () => {
    const page = open()
    edit(page.form(), { title: 'mine' })
    edit(page.form(), { title: 'a' })
    page.close()
    expect(open().form().notice).toBeNull()
  })

  test('别处改过：不自动恢复，选择恢复时只套用改过的字段', () => {
    const first = open()
    edit(first.form(), { title: 'mine' })
    first.close()
    const again = open({ ...A, model: 'm2' })
    expect(again.form().values).toEqual({ ...A, model: 'm2' })
    expect(again.form().notice).toBe('conflict')
    expect(unsaved()).toBe(true)
    act(() => again.form().restoreHeld())
    expect(again.form().values).toEqual({ ...A, title: 'mine', model: 'm2' })
    expect(again.form().notice).toBeNull()
  })

  test('异步字段还没到时先等着，到了再判断', () => {
    const first = open()
    edit(first.form(), { doc: 'draft' })
    first.close()
    const again = open({ ...A, doc: undefined })
    expect(again.form().notice).toBeNull()
    again.server(A)
    expect(again.form().values.doc).toBe('draft')
    expect(again.form().notice).toBe('restored')
  })

  test('离开之后保存才成功：草稿不再留着', () => {
    const page = open()
    edit(page.form(), { title: 'mine' })
    const saving = page.form()
    page.close()
    act(() => saving.markSaved({ title: 'mine' }))
    expect(unsaved()).toBe(false)
    expect(open({ ...A, title: 'mine' }).form().notice).toBeNull()
  })
})
