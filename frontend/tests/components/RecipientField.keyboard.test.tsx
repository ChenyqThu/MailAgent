// @vitest-environment happy-dom
//
// RecipientField — the compose §2 upgrade: keyboard chip navigation, paste
// split, internal/external distinction, cross-field dedup, the "添加 xxx" raw
// row, and the chip detail popover. Companion to RecipientField.autocomplete
// (dropdown fill) and ComposePanel (plain chip entry). Mocks useMailApi so the
// field runs the debounce → suggest flow without touching IPC/serve-api.

import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const { mockContactSuggest } = vi.hoisted(() => ({ mockContactSuggest: vi.fn() }))

vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ email: { contactSuggest: mockContactSuggest } })
}))

// chip 姓名的通讯录解析（08-28）——本文件测的是键盘/粘贴/去重，把它按「不在库」
// 短路（chip 显示裸地址，按地址找芯片的断言口径不变）。
vi.mock('@shared/components/contacts/hooks', () => ({
  useContactsEnabled: () => ({ enabled: true, loading: false }),
  useContactsApi: () => ({ resolve: vi.fn(async () => ({ items: {} })) })
}))

import i18n from '@shared/i18n'
import { __resetToastStore, useToastStore } from '@shared/state/toast'
import { RecipientField } from '../../src/shared/components/email/compose/RecipientField'

await i18n.changeLanguage('zh-CN')

beforeEach(() => {
  vi.clearAllMocks()
  mockContactSuggest.mockResolvedValue([])
})

afterEach(() => {
  cleanup()
})

/** 收件人芯片：完整地址在悬停提示里，按芯片上显示的文字找。 */
function chipOf(text: string): HTMLElement {
  const el = screen
    .getAllByText(text)
    .map((node) => node.closest<HTMLElement>('[data-recipient-chip]'))
    .find((node) => node !== null)
  if (!el) throw new Error(`no recipient chip shows ${text}`)
  return el
}

function renderWithClient(node: React.ReactNode): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>)
}

function setup(props: Partial<React.ComponentProps<typeof RecipientField>> = {}): {
  onChange: ReturnType<typeof vi.fn>
  input: HTMLInputElement
} {
  const onChange = vi.fn()
  const { values, ...rest } = props
  renderWithClient(
    <RecipientField
      label="To"
      values={values ?? []}
      placeholder="add"
      onChange={onChange}
      selfEmail="me@acme.com"
      {...rest}
    />
  )
  const input = screen.getByLabelText('To') as HTMLInputElement
  return { onChange, input }
}

describe('RecipientField — keyboard chip navigation', () => {
  test('Backspace on empty input enters chip-select, next Backspace removes the last chip', () => {
    const { onChange, input } = setup({ values: ['a@x.com', 'b@x.com'] })
    fireEvent.focus(input)
    fireEvent.keyDown(input, { key: 'Backspace' }) // enter selection (last = b)
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: 'Backspace' }) // remove selected chip
    expect(onChange).toHaveBeenCalledWith(['a@x.com'])
  })

  test('输入法组词时的退格和 ← 不选中芯片', () => {
    const { onChange, input } = setup({ values: ['a@x.com', 'b@x.com'] })
    fireEvent.focus(input)
    fireEvent.keyDown(input, { key: 'Backspace', isComposing: true, keyCode: 229 })
    fireEvent.keyDown(input, { key: 'ArrowLeft', isComposing: true, keyCode: 229 })
    fireEvent.keyDown(input, { key: 'Backspace' }) // 此时才选中最后一个
    expect(onChange).not.toHaveBeenCalled()
  })

  test('←/→ move the selection and Delete removes the highlighted chip', () => {
    const { onChange, input } = setup({ values: ['a@x.com', 'b@x.com', 'c@x.com'] })
    fireEvent.focus(input)
    fireEvent.keyDown(input, { key: 'Backspace' }) // select last (c)
    fireEvent.keyDown(input, { key: 'ArrowLeft' }) // → b
    fireEvent.keyDown(input, { key: 'Delete' }) // remove b
    expect(onChange).toHaveBeenCalledWith(['a@x.com', 'c@x.com'])
  })

  test('ArrowLeft at input start selects the last chip, Enter opens its detail popover', async () => {
    const { input } = setup({ values: ['bob@acme.com'] })
    fireEvent.focus(input)
    fireEvent.keyDown(input, { key: 'ArrowLeft' }) // empty input, cursor at 0 → select
    fireEvent.keyDown(input, { key: 'Enter' }) // open detail
    await waitFor(() => expect(screen.getByRole('dialog')).toBeTruthy())
  })
})

describe('RecipientField — paste split', () => {
  test('pasting multiple addresses splits them into one chip each', () => {
    const { onChange, input } = setup()
    fireEvent.focus(input)
    fireEvent.paste(input, {
      clipboardData: { getData: () => 'a@x.com, b@y.com; c@z.com' }
    })
    expect(onChange).toHaveBeenCalledWith(['a@x.com', 'b@y.com', 'c@z.com'])
  })
})

describe('RecipientField — canonical address parsing (codex Finding 6)', () => {
  test('pasting a display-name parens form yields the bare address (no stray parens)', () => {
    const { onChange, input } = setup()
    fireEvent.focus(input)
    fireEvent.paste(input, {
      clipboardData: { getData: () => 'Alice (alice@example.com)' }
    })
    expect(onChange).toHaveBeenCalledWith(['alice@example.com'])
  })

  test('pasting quoted and Name <a@b.c> forms yields bare addresses', () => {
    const { onChange, input } = setup()
    fireEvent.focus(input)
    fireEvent.paste(input, {
      clipboardData: { getData: () => `"Bob Li" <bob@y.com>; 'carol@z.org'` }
    })
    expect(onChange).toHaveBeenCalledWith(['bob@y.com', 'carol@z.org'])
  })

  test('typing Name <a@b.c> and committing with Enter yields the bare address', () => {
    const { onChange, input } = setup()
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'Dave <dave@x.com>' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onChange).toHaveBeenCalledWith(['dave@x.com'])
  })

  test('chip edit into an already-present address dedups (chip removed, case-insensitive)', async () => {
    const { onChange } = setup({ values: ['a@x.com', 'b@x.com'] })
    fireEvent.click(within(chipOf('b@x.com')).getByText('b@x.com'))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByText('编辑'))
    const editInput = (await screen.findByLabelText('编辑 b@x.com')) as HTMLInputElement
    fireEvent.change(editInput, { target: { value: 'A@X.com' } })
    fireEvent.blur(editInput)
    expect(onChange).toHaveBeenCalledWith(['a@x.com'])
  })

  test('chip edit into an invalid value stays in edit mode and says why; Esc keeps the original chip', async () => {
    const { onChange } = setup({ values: ['a@x.com'] })
    fireEvent.click(within(chipOf('a@x.com')).getByText('a@x.com'))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByText('编辑'))
    const editInput = (await screen.findByLabelText('编辑 a@x.com')) as HTMLInputElement
    fireEvent.change(editInput, { target: { value: 'not-an-email' } })
    fireEvent.blur(editInput)
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByLabelText('编辑 a@x.com')).toBe(editInput)
    expect(screen.getByRole('alert').textContent).toContain('「not-an-email」不是完整的邮箱地址')
    fireEvent.keyDown(editInput, { key: 'Escape' })
    expect(chipOf('a@x.com')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
    expect(onChange).not.toHaveBeenCalled()
  })

  test('输入法组词时的回车和 Esc 不结束芯片编辑', async () => {
    const { onChange } = setup({ values: ['a@x.com'] })
    fireEvent.click(within(chipOf('a@x.com')).getByText('a@x.com'))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByText('编辑'))
    const editInput = (await screen.findByLabelText('编辑 a@x.com')) as HTMLInputElement
    fireEvent.change(editInput, { target: { value: 'alan@x.com' } })
    fireEvent.keyDown(editInput, { key: 'Enter', isComposing: true, keyCode: 229 })
    fireEvent.keyDown(editInput, { key: 'Escape', isComposing: true, keyCode: 229 })
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByLabelText('编辑 a@x.com')).toBe(editInput)

    fireEvent.keyDown(editInput, { key: 'Enter' })
    expect(onChange).toHaveBeenCalledWith(['alan@x.com'])
  })

  test('chip edit trims wrapping punctuation before committing', async () => {
    const { onChange } = setup({ values: ['a@x.com'] })
    fireEvent.click(within(chipOf('a@x.com')).getByText('a@x.com'))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByText('编辑'))
    const editInput = (await screen.findByLabelText('编辑 a@x.com')) as HTMLInputElement
    fireEvent.change(editInput, { target: { value: '(alan@x.com)' } })
    fireEvent.blur(editInput)
    expect(onChange).toHaveBeenCalledWith(['alan@x.com'])
  })
})

describe('RecipientField — internal / external', () => {
  test('an out-of-domain chip shows the external marker; an internal one does not', () => {
    // external
    const onChange = vi.fn()
    renderWithClient(
      <RecipientField
        label="To"
        values={['ext@other.com']}
        placeholder="add"
        onChange={onChange}
        internalDomains={['acme.com']}
      />
    )
    expect(screen.getByRole('img', { name: '外部联系人' })).toBeTruthy()
    cleanup()

    // internal
    renderWithClient(
      <RecipientField
        label="To"
        values={['bob@acme.com']}
        placeholder="add"
        onChange={onChange}
        internalDomains={['acme.com']}
      />
    )
    expect(screen.queryByRole('img', { name: '外部联系人' })).toBeNull()
  })

  test('falls back to the fixed org whitelist when no internalDomains prop is given', () => {
    const onChange = vi.fn()
    renderWithClient(
      <RecipientField
        label="To"
        values={['stranger@elsewhere.com']}
        placeholder="add"
        onChange={onChange}
        selfEmail="me@omadanetworks.com"
      />
    )
    expect(screen.getByRole('img', { name: '外部联系人' })).toBeTruthy()
    cleanup()

    // all three org domains classify as internal by default
    renderWithClient(
      <RecipientField
        label="To"
        values={['a@tp-link.com', 'b@tp-link.com.hk', 'c@omadanetworks.com']}
        placeholder="add"
        onChange={onChange}
      />
    )
    expect(screen.queryByRole('img', { name: '外部联系人' })).toBeNull()
  })
})

describe('RecipientField — cross-field dedup (excludeEmails)', () => {
  test('excludeEmails feeds the suggestion query exclude list', async () => {
    const onChange = vi.fn()
    renderWithClient(
      <RecipientField
        label="Cc"
        values={[]}
        placeholder="cc"
        onChange={onChange}
        selfEmail="me@acme.com"
        excludeEmails={['dup@x.com']}
      />
    )
    const input = screen.getByLabelText('Cc')
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'd' } })
    await waitFor(() => expect(mockContactSuggest).toHaveBeenCalled())
    const lastCall = mockContactSuggest.mock.calls.at(-1) as [string, number, string[]]
    expect(lastCall[2]).toEqual(expect.arrayContaining(['me@acme.com', 'dup@x.com']))
  })

  test('an excluded address is blocked from being added and shows no "添加" row', async () => {
    const onChange = vi.fn()
    renderWithClient(
      <RecipientField
        label="Cc"
        values={[]}
        placeholder="cc"
        onChange={onChange}
        excludeEmails={['dup@x.com']}
      />
    )
    const input = screen.getByLabelText('Cc')
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'dup@x.com' } })
    await waitFor(() => expect(mockContactSuggest).toHaveBeenCalled())
    expect(screen.queryByText(/添加/)).toBeNull()
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onChange).not.toHaveBeenCalled()
  })
})

describe('RecipientField — "添加 xxx" raw row', () => {
  test('a valid unmatched email surfaces a raw-add row that fills on click', async () => {
    const { onChange, input } = setup()
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'new@x.com' } })
    const row = await screen.findByText((t) => t.includes('添加'))
    fireEvent.mouseDown(row) // preventDefault keeps input focused
    fireEvent.click(row)
    expect(onChange).toHaveBeenCalledWith(['new@x.com'])
  })
})

describe('RecipientField — 打完整地址回车，加进来的就是这个地址 (compose-n01)', () => {
  test('下拉里往来更多的人排在前面：回车加的仍是与输入完全相同的那位', async () => {
    mockContactSuggest.mockResolvedValue([
      { email: 'wang.li@corp.com', name: 'Wang Li', count: 9 },
      { email: 'li@corp.com', name: 'Li', count: 1 }
    ])
    const { onChange, input } = setup()
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'li@corp.com' } })
    await screen.findByText('Wang Li')
    expect(input.getAttribute('aria-activedescendant')).toMatch(/-li@corp\.com$/)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onChange).toHaveBeenCalledWith(['li@corp.com'])
  })

  test('下拉里没有这个人：默认高亮「添加」行，Tab 加的是打的地址', async () => {
    mockContactSuggest.mockResolvedValue([{ email: 'wang.li@corp.com', name: 'Wang Li', count: 9 }])
    const { onChange, input } = setup()
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'li@corp.com' } })
    await screen.findByText('Wang Li')
    expect(input.getAttribute('aria-activedescendant')).toMatch(/-rawadd$/)
    fireEvent.keyDown(input, { key: 'Tab' })
    expect(onChange).toHaveBeenCalledWith(['li@corp.com'])
  })

  test('用 ↑↓ 挪过高亮后回车按挪到的那行选；再改输入就回到默认', async () => {
    mockContactSuggest.mockResolvedValue([{ email: 'wang.li@corp.com', name: 'Wang Li', count: 9 }])
    const { onChange, input } = setup()
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'li@corp.com' } })
    await screen.findByText('Wang Li')
    fireEvent.keyDown(input, { key: 'ArrowDown' }) // 添加行 → 回到第一行
    expect(input.getAttribute('aria-activedescendant')).toMatch(/-wang\.li@corp\.com$/)
    fireEvent.change(input, { target: { value: 'li@corp.co' } })
    fireEvent.change(input, { target: { value: 'li@corp.com' } })
    expect(input.getAttribute('aria-activedescendant')).toMatch(/-rawadd$/)
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onChange).toHaveBeenCalledWith(['wang.li@corp.com'])
  })

  test('下拉刚好出现在静止的鼠标下面（只有 mouseenter，没有移动）：回车仍加打的地址', async () => {
    mockContactSuggest.mockResolvedValue([
      { email: 'wang.li@corp.com', name: 'Wang Li', count: 9 },
      { email: 'li@corp.com', name: 'Li', count: 1 }
    ])
    const { onChange, input } = setup()
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'li@corp.com' } })
    fireEvent.mouseEnter((await screen.findByText('Wang Li')).closest('button')!)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onChange).toHaveBeenCalledWith(['li@corp.com'])
  })

  test('鼠标在下拉里移到某一行：回车选这一行', async () => {
    mockContactSuggest.mockResolvedValue([
      { email: 'wang.li@corp.com', name: 'Wang Li', count: 9 },
      { email: 'li@corp.com', name: 'Li', count: 1 }
    ])
    const { onChange, input } = setup()
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'li@corp.com' } })
    fireEvent.mouseMove((await screen.findByText('Wang Li')).closest('button')!)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onChange).toHaveBeenCalledWith(['wang.li@corp.com'])
  })

  test('打的地址已在这一栏：回车不换成下拉里的另一个人', async () => {
    mockContactSuggest.mockResolvedValue([{ email: 'wang.li@corp.com', name: 'Wang Li', count: 9 }])
    const { onChange, input } = setup({ values: ['li@corp.com'] })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'li@corp.com' } })
    await screen.findByText('Wang Li')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onChange).not.toHaveBeenCalled()
    expect(input.value).toBe('')
  })
})

describe('RecipientField — detail popover', () => {
  test('clicking a chip opens the detail popover; 移除 removes it', async () => {
    const { onChange } = setup({ values: ['bob@acme.com'] })
    fireEvent.click(within(chipOf('bob@acme.com')).getByText('bob@acme.com'))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByText('移除'))
    expect(onChange).toHaveBeenCalledWith([])
  })

  test('编辑 turns the chip into an inline input that commits on blur', async () => {
    const { onChange } = setup({ values: ['bob@acme.com'] })
    fireEvent.click(within(chipOf('bob@acme.com')).getByText('bob@acme.com'))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByText('编辑'))
    const editInput = (await screen.findByLabelText('编辑 bob@acme.com')) as HTMLInputElement
    fireEvent.change(editInput, { target: { value: 'bobby@acme.com' } })
    fireEvent.blur(editInput)
    expect(onChange).toHaveBeenCalledWith(['bobby@acme.com'])
  })
})

describe('RecipientField — 复制邮箱', () => {
  test.each([
    ['成功', () => Promise.resolve(), '已复制 bob@acme.com'],
    ['失败', () => Promise.reject(new Error('denied')), '复制失败']
  ])('%s后弹层关掉，用提示说明结果', async (_name, writeText, title) => {
    __resetToastStore()
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
    setup({ values: ['bob@acme.com'] })
    fireEvent.click(within(chipOf('bob@acme.com')).getByText('bob@acme.com'))
    fireEvent.click(await screen.findByRole('button', { name: '复制邮箱' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    await waitFor(() => expect(useToastStore.getState().items[0]?.title).toBe(title))
    vi.unstubAllGlobals()
  })
})

describe('RecipientField — 加不进来的地址要说清楚 (compose-n05)', () => {
  test('输入自己的地址回车：留在输入框里，说明是自己的地址', () => {
    const { onChange, input } = setup()
    fireEvent.change(input, { target: { value: 'me@acme.com' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onChange).not.toHaveBeenCalled()
    expect(input.value).toBe('me@acme.com')
    expect(screen.getByRole('alert').textContent).toBe('这是你自己的地址')
    fireEvent.change(input, { target: { value: 'me@acme.co' } })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  test('地址已经在抄送里：说明在哪一栏，点「移到这里」挪过来', () => {
    const onMoveHere = vi.fn()
    const { onChange, input } = setup({
      excludeEmails: ['dup@x.com'],
      locate: (email) => (email.toLowerCase() === 'dup@x.com' ? '抄送' : null),
      onMoveHere
    })
    fireEvent.change(input, { target: { value: 'ok@x.com, DUP@x.com' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onChange).toHaveBeenCalledWith(['ok@x.com'])
    expect(input.value).toBe('DUP@x.com')
    expect(screen.getByRole('alert').textContent).toContain('已在抄送里')
    fireEvent.click(screen.getByRole('button', { name: '移到这里' }))
    expect(onMoveHere).toHaveBeenCalledWith('DUP@x.com')
    expect(input.value).toBe('')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  test('下拉里有别的人时，回车打的是另一栏里的地址：不换成下拉里的人', async () => {
    mockContactSuggest.mockResolvedValue([{ email: 'dupe@x.com', name: 'Dupe', count: 1 }])
    const { onChange, input } = setup({
      excludeEmails: ['dup@x.com'],
      locate: () => '抄送'
    })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'dup@x.com' } })
    await screen.findByRole('listbox')
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByRole('alert').textContent).toContain('已在抄送里')
  })

  test('chip 改成不合法的样子还没改好：算作这一栏没写完的文字，发送会被拦下；Esc 后不再算', async () => {
    const onInputChange = vi.fn()
    setup({ values: ['a@x.com'], onInputChange })
    fireEvent.click(within(chipOf('a@x.com')).getByText('a@x.com'))
    fireEvent.click(within(await screen.findByRole('dialog')).getByText('编辑'))
    const editInput = (await screen.findByLabelText('编辑 a@x.com')) as HTMLInputElement
    fireEvent.change(editInput, { target: { value: 'a@' } })
    fireEvent.blur(editInput)
    expect(onInputChange).toHaveBeenLastCalledWith('a@')
    fireEvent.keyDown(editInput, { key: 'Escape' })
    expect(onInputChange).toHaveBeenLastCalledWith('')
  })

  test('编辑 chip 改成自己的地址：留在编辑态并说明', async () => {
    const { onChange } = setup({ values: ['a@x.com'] })
    fireEvent.click(within(chipOf('a@x.com')).getByText('a@x.com'))
    fireEvent.click(within(await screen.findByRole('dialog')).getByText('编辑'))
    const editInput = (await screen.findByLabelText('编辑 a@x.com')) as HTMLInputElement
    fireEvent.change(editInput, { target: { value: 'me@acme.com' } })
    fireEvent.keyDown(editInput, { key: 'Enter' })
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByLabelText('编辑 a@x.com')).toBe(editInput)
    expect(screen.getByRole('alert').textContent).toBe('这是你自己的地址')
  })
})

describe('RecipientField — 补全失败或没有匹配 (compose-n10)', () => {
  test('没有匹配的联系人：说出来；输入是完整地址时不说', async () => {
    const { input } = setup()
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '张' } })
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('没有匹配的联系人'))
    fireEvent.change(input, { target: { value: 'new@x.com' } })
    await screen.findByRole('listbox')
    expect(screen.queryByText('没有匹配的联系人')).toBeNull()
  })

  test('查询失败：说明查不到，可以直接输入完整邮箱', async () => {
    mockContactSuggest.mockRejectedValue(new Error('boom'))
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const { input } = setup()
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '张' } })
    await waitFor(() =>
      expect(screen.getByRole('status').textContent).toBe('联系人查不到，可以直接输入完整邮箱')
    )
  })
})

describe('RecipientField — 地址没写完整', () => {
  const HELP = '「ada」不是完整的邮箱地址，要写成 name@example.com 这样'
  const typeAda = (input: HTMLInputElement): void => {
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'ada' } })
  }

  test('打字时仍说没有匹配；回车后说地址不完整；改了字就收掉', async () => {
    const { input, onChange } = setup()
    typeAda(input)
    await screen.findByText('没有匹配的联系人')
    expect(screen.queryByRole('alert')).toBeNull()

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(screen.getByRole('alert').textContent).toBe(HELP)
    expect(input.getAttribute('aria-invalid')).toBe('true')
    expect(input.value).toBe('ada')
    expect(onChange).not.toHaveBeenCalled()

    fireEvent.change(input, { target: { value: 'ada@' } })
    expect(screen.queryByRole('alert')).toBeNull()
  })

  test('还没查完就离开输入框：查完确实没有这个人才说', async () => {
    const { input } = setup()
    typeAda(input)
    fireEvent.blur(input)
    expect(screen.queryByRole('alert')).toBeNull()
    expect((await screen.findByRole('alert')).textContent).toBe(HELP)
  })

  test('有匹配的联系人时离开输入框：不说地址不完整', async () => {
    mockContactSuggest.mockResolvedValue([{ email: 'ada@x.com', name: 'Ada' }])
    const { input } = setup()
    typeAda(input)
    await screen.findByRole('listbox')
    fireEvent.blur(input)
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  test('一串里只有一段不是地址：地址收成收件人，说明剩下的那段', async () => {
    const onChange = vi.fn()
    function Field(): React.ReactElement {
      const [values, setValues] = useState<string[]>([])
      onChange.mockImplementation(setValues)
      return <RecipientField label="To" values={values} placeholder="add" onChange={onChange} />
    }
    renderWithClient(<Field />)
    const input = screen.getByLabelText('To') as HTMLInputElement
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: 'bob@x.com, ada' } })
    fireEvent.blur(input)
    expect(chipOf('bob@x.com')).toBeTruthy()
    expect((await screen.findByRole('alert')).textContent).toBe(HELP)
  })

  test('输入法选字的回车、⌘↩ 都不触发', async () => {
    const { input } = setup()
    typeAda(input)
    await screen.findByText('没有匹配的联系人')
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
    fireEvent.keyDown(input, { key: 'Enter', metaKey: true })
    expect(screen.queryByRole('alert')).toBeNull()
  })
})

describe('RecipientField — 收件人总数', () => {
  afterEach(() => vi.restoreAllMocks())

  test('要滚动才看得全时写出总数，放得下时不写', () => {
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(94)
    const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(94)
    const values = Array.from({ length: 23 }, (_, i) => `p${i}@x.com`)
    setup({ values })
    expect(screen.queryByText('共 23 位')).toBeNull()
    cleanup()
    height.mockReturnValue(240)
    setup({ values })
    expect(screen.getByText('共 23 位')).toBeTruthy()
  })
})
