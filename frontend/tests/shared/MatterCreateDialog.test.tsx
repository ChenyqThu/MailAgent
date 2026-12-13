// @vitest-environment happy-dom

import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'

import i18n from '../../src/shared/i18n'
import { MatterCreateDialog } from '../../src/shared/components/matters/MatterCreateDialog'
import { resetMatterCreateDrafts } from '../../src/shared/components/matters/matterCreateDraft'
import { usesCommandKey } from '../../src/shared/lib/formatShortcut'

await i18n.changeLanguage('zh-CN')

afterEach(() => {
  cleanup()
  resetMatterCreateDrafts()
  vi.unstubAllGlobals()
})

test('shows explainable duplicate candidates without blocking creation', async () => {
  const reasonLabel = '关联资料重叠'
  const evidence = 'mailagent:thread:thread-1'
  const fetchMock = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({
    status: 'success',
    schema_version: 1,
    data: {
      items: [{
        matter: {
          public_id: 'MAT-0012',
          title: 'Existing vendor launch',
          status: 'active',
          health: 'on_track',
          priority: 'p1',
          updated_at: 1
        },
        confidence: 0.84,
        reasons: [{ kind: 'resource_overlap', label: reasonLabel, weight: 0.48, evidence: [evidence] }]
      }]
    }
  }), { status: 200, headers: { 'content-type': 'application/json' } }))
  vi.stubGlobal('fetch', fetchMock)
  const onCreate = vi.fn()
  const onUseExisting = vi.fn()
  const view = render(
    <MatterCreateDialog
      open
      source={source()}
      onClose={vi.fn()}
      onCreate={onCreate}
      onUseExisting={onUseExisting}
    />
  )

  expect(await view.findByText('Existing vendor launch')).toBeTruthy()
  expect(view.getByText(reasonLabel)).toBeTruthy()
  expect(view.getByText(new RegExp(evidence))).toBeTruthy()
  expect(view.getByText('匹配置信度 84%')).toBeTruthy()
  expect(view.getByText('没有合适的就忽略这些提示，继续创建。')).toBeTruthy()

  fireEvent.click(view.getByRole('button', { name: /加入已有事项/ }))
  await waitFor(() => expect(onUseExisting).toHaveBeenCalledWith(expect.objectContaining({
    matter: expect.objectContaining({ public_id: 'MAT-0012' })
  }), 'thread'))

  fireEvent.click(view.getByRole('button', { name: '新建事项' }))
  expect(onCreate).toHaveBeenCalledTimes(1)
  expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toMatchObject({
    title: 'Vendor launch',
    resources: [{ provider: 'mailagent', kind: 'thread', external_key: 'thread:thread-1' }]
  })
})

describe('MatterCreateDialog email source scope', () => {
  test('does not render link scope without an email source', () => {
    const view = render(<MatterCreateDialog open onClose={vi.fn()} onCreate={vi.fn()} />)
    expect(view.queryByRole('tablist', { name: '关联范围' })).toBeNull()
  })

  test('defaults to the whole thread when thread id is available', async () => {
    const view = render(
      <MatterCreateDialog
        open
        source={source({ threadId: 'thread-1', threadCount: 4 })}
        onClose={vi.fn()}
        onCreate={vi.fn()}
      />
    )
    await waitFor(() => expect(view.getByDisplayValue('Vendor launch')).toBeTruthy())
    expect(view.getByRole('tab', { name: '整条会话 · 4 封' }).getAttribute('aria-selected')).toBe('true')
  })

  test('disables thread scope and submits single when thread id is unavailable', async () => {
    const onCreate = vi.fn()
    const view = render(
      <MatterCreateDialog
        open
        source={source({ threadId: null })}
        onClose={vi.fn()}
        onCreate={onCreate}
      />
    )
    await waitFor(() => expect(view.getByDisplayValue('Vendor launch')).toBeTruthy())
    expect((view.getByRole('tab', { name: /整条会话/ }) as HTMLButtonElement).disabled).toBe(true)
    expect(view.getByText('这封邮件没有可用会话，只能关联当前邮件')).toBeTruthy()
    fireEvent.click(view.getByRole('button', { name: '新建事项' }))
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({
      source_resource: expect.objectContaining({ link_scope: 'single', internal_id: 42856 })
    }), expect.any(Function))
  })
})

describe('MatterCreateDialog create research', () => {
  test('prefills editable fields and advisory lists without changing the create payload', async () => {
    const draftResponse = {
      source: { internal_id: 42856, thread_id: 'thread-1', link_scope: 'thread' },
      draft: {
        title: 'Researched vendor launch',
        matter_type: '商务',
        // 调研链路没有 LLM，只填得起背景；目标恒空串由 owner 自己补（v61）。
        background: 'Coordinate the renewal and launch plan.',
        goal: '',
        resources: [
          {
            provider: 'mailagent',
            kind: 'email',
            external_key: 'email:42856',
            title: '[External] Vendor launch',
            url: null,
            excerpt: null,
            reason: { kind: 'source_email', label: '源邮件', evidence: ['42856'] }
          },
          {
            provider: 'notion',
            kind: 'doc',
            external_key: 'notion:page-1',
            title: 'Vendor rollout plan',
            url: 'https://notion.example/page-1',
            excerpt: null,
            reason: { kind: 'notion_search_match', label: 'Notion 搜索命中', evidence: ['Vendor launch'] }
          }
        ],
        stakeholders: [
          {
            email: 'alex@example.com',
            display_name: 'Alex',
            reason: { kind: 'sender', label: '邮件发件人', evidence: ['alex@example.com'] }
          }
        ],
        duplicate_candidates: []
      },
      research: {
        thread_email_count: 3,
        related_email_count: 1,
        notion_status: 'searched',
        warnings: []
      }
    }
    const fetchMock = vi.fn<typeof fetch>(async (input: RequestInfo | URL) => {
      const url = String(input)
      const data = url.endsWith('/matters/create-draft') ? draftResponse : { items: [] }
      return new Response(JSON.stringify({ status: 'success', schema_version: 1, data }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const onCreate = vi.fn()
    const view = render(
      <MatterCreateDialog
        open
        source={source()}
        onClose={vi.fn()}
        onCreate={onCreate}
      />
    )

    fireEvent.click(view.getByRole('button', { name: '调研并预填' }))
    expect(view.getByRole('status').textContent).toContain('正在读取邮件会话与成员')

    expect(await view.findByDisplayValue('Researched vendor launch')).toBeTruthy()
    expect(view.getByDisplayValue('Coordinate the renewal and launch plan.')).toBeTruthy()
    // 🔴 「目标」框必须存在且为空 —— 拆两列后草稿只填一半，另一半不能凭空补。
    expect((view.getByRole('textbox', { name: '目标' }) as HTMLTextAreaElement).value).toBe('')
    expect(view.getByRole('combobox', { name: '类型' }).textContent).toContain('商务')
    expect(view.getByText('Vendor rollout plan')).toBeTruthy()
    expect(view.getByText('Alex · alex@example.com')).toBeTruthy()
    expect(view.getByText('以下是 AI 建议，不会自动创建或写入；标题、类型、描述和建议清单都可以继续调整。')).toBeTruthy()

    fireEvent.click(view.getByRole('button', { name: '移除建议资源 Vendor rollout plan' }))
    fireEvent.click(view.getByRole('button', { name: '移除建议干系人 alex@example.com' }))
    expect(view.queryByText('Vendor rollout plan')).toBeNull()
    expect(view.queryByText('Alex · alex@example.com')).toBeNull()

    fireEvent.change(view.getByRole('textbox', { name: '标题' }), {
      target: { value: 'User edited title' }
    })
    fireEvent.click(view.getByRole('button', { name: '新建事项' }))

    expect(onCreate).toHaveBeenCalledTimes(1)
    const createInput = onCreate.mock.calls[0][0]
    expect(createInput).toMatchObject({
      title: 'User edited title',
      matter_type: '商务',
      background: 'Coordinate the renewal and launch plan.',
      goal: '',
      source_resource: {
        provider: 'mailagent',
        kind: 'email',
        internal_id: 42856,
        link_scope: 'thread'
      }
    })
    expect(createInput).not.toHaveProperty('resources')
    expect(createInput).not.toHaveProperty('stakeholders')
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toMatchObject({
      internal_id: 42856,
      thread_id: 'thread-1',
      link_scope: 'thread',
      title: 'Vendor launch'
    })
  })

  test('keeps manual creation available when research fails', async () => {
    const fetchMock = vi.fn<typeof fetch>(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (!url.endsWith('/matters/create-draft')) {
        return new Response(JSON.stringify({ status: 'success', schema_version: 1, data: { items: [] } }), {
          status: 200,
          headers: { 'content-type': 'application/json' }
        })
      }
      return new Response(JSON.stringify({
        status: 'error',
        schema_version: 1,
        error: { code: 'E_UPSTREAM', message: 'Email research unavailable' }
      }), { status: 502, headers: { 'content-type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)
    const onCreate = vi.fn()
    const view = render(
      <MatterCreateDialog
        open
        source={source()}
        onClose={vi.fn()}
        onCreate={onCreate}
      />
    )

    fireEvent.click(view.getByRole('button', { name: '调研并预填' }))
    const alert = await view.findByRole('alert')
    expect(alert.textContent).toContain('你仍可直接修改下面的表单')
    expect(alert.textContent).not.toContain('Email research unavailable')
    expect(alert.textContent).not.toContain('。。')

    fireEvent.change(view.getByRole('textbox', { name: '标题' }), {
      target: { value: 'Manual fallback title' }
    })
    fireEvent.click(view.getByRole('button', { name: '新建事项' }))
    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ title: 'Manual fallback title' }), expect.any(Function))
  })
})

describe('MatterCreateDialog type selection', () => {
  test('submits null when the type is not specified', () => {
    const onCreate = vi.fn()
    const view = render(<MatterCreateDialog open onClose={vi.fn()} onCreate={onCreate} />)

    fireEvent.change(view.getByRole('textbox', { name: '标题' }), {
      target: { value: 'Launch readiness' }
    })
    fireEvent.click(view.getByRole('button', { name: '新建事项' }))

    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ matter_type: null }), expect.any(Function))
  })

  test('submits a selected built-in type', async () => {
    const onCreate = vi.fn()
    const view = render(<MatterCreateDialog open onClose={vi.fn()} onCreate={onCreate} />)

    fireEvent.change(view.getByRole('textbox', { name: '标题' }), {
      target: { value: 'Launch readiness' }
    })
    fireEvent.click(view.getByRole('combobox', { name: '类型' }))
    fireEvent.click(await view.findByRole('option', { name: '商务' }))
    fireEvent.click(view.getByRole('button', { name: '新建事项' }))

    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ matter_type: '商务' }), expect.any(Function))
  })

  test('keeps the custom type escape hatch and resets it on reopen', async () => {
    const onCreate = vi.fn()
    const view = render(<MatterCreateDialog open onClose={vi.fn()} onCreate={onCreate} />)

    fireEvent.change(view.getByRole('textbox', { name: '标题' }), {
      target: { value: 'Launch readiness' }
    })
    fireEvent.click(view.getByRole('combobox', { name: '类型' }))
    fireEvent.click(await view.findByRole('option', { name: '自定义…' }))
    fireEvent.change(view.getByRole('textbox', { name: '自定义…' }), {
      target: { value: '  合规审查  ' }
    })
    fireEvent.click(view.getByRole('button', { name: '新建事项' }))

    expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ matter_type: '合规审查' }), expect.any(Function))

    // 创建成功之后草稿作废。
    onCreate.mock.calls[0][1]()
    view.rerender(<MatterCreateDialog open={false} onClose={vi.fn()} onCreate={onCreate} />)
    view.rerender(<MatterCreateDialog open onClose={vi.fn()} onCreate={onCreate} />)
    await waitFor(() => expect(view.getByRole('combobox', { name: '类型' }).textContent).toContain('未指定'))
    expect(view.queryByRole('textbox', { name: '自定义…' })).toBeNull()
  })
})

describe('MatterCreateDialog 键盘与草稿', () => {
  type DialogProps = React.ComponentProps<typeof MatterCreateDialog>
  const titleBox = () => screen.getByRole<HTMLInputElement>('textbox', { name: '标题' })
  const goalBox = () => screen.getByRole<HTMLTextAreaElement>('textbox', { name: '目标' })
  const type = (element: HTMLElement, value: string): void =>
    void fireEvent.change(element, { target: { value } })

  function setup(props: Partial<DialogProps> = {}) {
    const onClose = vi.fn()
    const onCreate = vi.fn()
    const element = (extra: Partial<DialogProps>) => (
      <MatterCreateDialog open onClose={onClose} onCreate={onCreate} {...props} {...extra} />
    )
    const view = render(element({}))
    return {
      onClose,
      onCreate,
      show: (extra: Partial<DialogProps>) => view.rerender(element(extra)),
      reopen: (extra: Partial<DialogProps> = {}) => {
        view.rerender(element({ open: false }))
        view.rerender(element(extra))
      }
    }
  }

  test('Esc 关闭；下拉开着时只关下拉', async () => {
    const { onClose } = setup()
    fireEvent.click(screen.getByRole('combobox', { name: '类型' }))
    const option = await screen.findByRole('option', { name: '商务' })
    fireEvent.keyDown(option, { key: 'Escape' })
    expect(onClose).not.toHaveBeenCalled()

    await waitFor(() => expect(screen.queryByRole('option', { name: '商务' })).toBeNull())
    fireEvent.keyDown(titleBox(), { key: 'Escape' })
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  test('标题框 ↩ 和任意处 ⌘↩ 提交（只认本平台的主修饰键）；目标框里的 ↩ 留给换行；拼音选字和空标题不提交', () => {
    const { onCreate } = setup()
    fireEvent.keyDown(titleBox(), { key: 'Enter' })
    type(titleBox(), '续签合同')
    fireEvent.keyDown(titleBox(), { key: 'Enter', isComposing: true })
    fireEvent.keyDown(goalBox(), { key: 'Enter' })
    expect(onCreate).not.toHaveBeenCalled()

    fireEvent.keyDown(titleBox(), { key: 'Enter' })
    const [mod, other] = usesCommandKey()
      ? [{ metaKey: true }, { ctrlKey: true }]
      : [{ ctrlKey: true }, { metaKey: true }]
    fireEvent.keyDown(goalBox(), { key: 'Enter', ...other })
    expect(onCreate).toHaveBeenCalledTimes(1)
    fireEvent.keyDown(goalBox(), { key: 'Enter', ...mod })
    expect(onCreate).toHaveBeenCalledTimes(2)
  })

  test('打开时焦点在标题上，Tab 在对话框里循环；关闭按钮有名字', async () => {
    setup()
    await waitFor(() => expect(document.activeElement).toBe(titleBox()))
    type(titleBox(), '续签')
    const submit = screen.getByRole('button', { name: '新建事项' })
    submit.focus()
    fireEvent.keyDown(submit, { key: 'Tab' })
    expect(document.activeElement).toBe(screen.getByRole('button', { name: '关闭' }))
  })

  test('关掉再打开恢复草稿；「清空草稿」回到空白，之后不再恢复', async () => {
    const { reopen } = setup()
    type(titleBox(), '续签合同')
    type(goalBox(), '签完')
    reopen()
    expect(titleBox().value).toBe('续签合同')
    expect(goalBox().value).toBe('签完')
    expect(screen.getByText(/已恢复上次没写完的草稿/)).toBeTruthy()

    fireEvent.click(screen.getByRole('button', { name: '清空草稿' }))
    expect(titleBox().value).toBe('')
    expect(document.activeElement).toBe(titleBox())
    reopen()
    expect(goalBox().value).toBe('')
    expect(screen.queryByText(/已恢复上次没写完的草稿/)).toBeNull()
  })

  test('弹窗整个卸载（离开事项页）也不丢', () => {
    setup()
    type(titleBox(), '续签合同')
    cleanup()
    setup()
    expect(titleBox().value).toBe('续签合同')
  })

  test('创建失败草稿还在，创建成功才删', () => {
    const { onCreate, reopen } = setup()
    type(titleBox(), '续签合同')
    fireEvent.keyDown(titleBox(), { key: 'Enter' })
    reopen()
    expect(titleBox().value).toBe('续签合同')
    onCreate.mock.calls[0][1]()
    reopen()
    expect(titleBox().value).toBe('')
  })

  test('每封来源邮件各存一份，互不串', () => {
    const { reopen } = setup({ source: source() })
    type(goalBox(), '甲的目标')
    reopen({ source: source({ internalId: 7, subject: '另一封' }) })
    expect(goalBox().value).toBe('')
    expect(titleBox().value).toBe('另一封')
    reopen()
    expect(goalBox().value).toBe('甲的目标')
  })

  test('按筛选带入标题、标签和优先级：说明带入了什么，标签可以移除', () => {
    const tag = { name: '法务', color: '--c-accent', shape: 'circle', usage_count: 1 }
    const { onCreate, show } = setup({
      defaults: { title: '续签', tags: ['法务'], priority: 'p0' },
      tagDefinitions: [tag] as unknown as DialogProps['tagDefinitions']
    })
    expect(screen.getByText('已按当前筛选填好标签和优先级，可以修改')).toBeTruthy()
    fireEvent.keyDown(titleBox(), { key: 'Enter' })
    expect(onCreate.mock.calls[0][0]).toMatchObject({
      title: '续签',
      tags: ['法务'],
      priority: 'p0'
    })

    fireEvent.click(screen.getByRole('button', { name: i18n.t('matters.actions.removeTag', { tag: '法务' }) }))
    fireEvent.keyDown(titleBox(), { key: 'Enter' })
    expect(onCreate.mock.calls[1][0].tags).toBeUndefined()

    show({ open: false })
    show({ defaults: { priority: 'p0' } })
    expect(screen.getByText('已按当前筛选填好优先级，可以修改')).toBeTruthy()
  })

  test('检查重复时只在标题下的固定行里说明，没有候选就不插入区块', async () => {
    let finish: (value: Response) => void = () => {}
    vi.stubGlobal(
      'fetch',
      vi.fn(() => new Promise<Response>((resolve) => (finish = resolve)))
    )
    setup()
    const note = titleBox().closest('div')!.querySelector('[aria-live]')!
    expect(note.textContent).toBe('')
    type(titleBox(), '续签合同')
    await waitFor(() => expect(note.textContent).toBe('正在检查重复事项…'))
    expect(screen.queryByText('没有合适的就忽略这些提示，继续创建。')).toBeNull()
    finish(
      new Response(JSON.stringify({ status: 'success', schema_version: 1, data: { items: [] } }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    )
    await waitFor(() => expect(note.textContent).toBe(''))
    expect(note.isConnected).toBe(true)
  })
})

describe('MatterCreateDialog 第二轮', () => {
  const titleBox = () => screen.getByRole<HTMLInputElement>('textbox', { name: '标题' })
  const okResponse = (items: unknown[]) =>
    new Response(JSON.stringify({ status: 'success', schema_version: 1, data: { items } }), {
      status: 200,
      headers: { 'content-type': 'application/json' }
    })
  const candidate = {
    matter: {
      public_id: 'MAT-0012',
      title: '续签合同（旧）',
      status: 'active',
      health: 'on_track',
      priority: 'p1',
      updated_at: 1
    },
    confidence: 0.8,
    reasons: [{ kind: 'title', label: '标题相近', weight: 0.5, evidence: [] }]
  }

  test('提交按钮悬停时说明 ⌘↩ 可以提交', async () => {
    render(<MatterCreateDialog open onClose={vi.fn()} onCreate={vi.fn()} />)
    fireEvent.change(titleBox(), { target: { value: '续签合同' } })
    fireEvent.focus(screen.getByRole('button', { name: '新建事项' }))
    expect((await screen.findByRole('tooltip')).textContent).toMatch(/新建事项.*(⌘↩|Ctrl\+↩)/)
  })

  test('标签选择器里能当场新建标签；非默认样式在创建成功后才写', async () => {
    const fetchMock = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      okResponse([])
    )
    vi.stubGlobal('fetch', fetchMock)
    const onCreate = vi.fn()
    render(<MatterCreateDialog open onClose={vi.fn()} onCreate={onCreate} tagDefinitions={[]} />)
    fireEvent.change(titleBox(), { target: { value: '续签合同' } })
    fireEvent.click(screen.getByRole('button', { name: '标签' }))
    const search = await screen.findByPlaceholderText(i18n.t('matters.tags.search'))
    fireEvent.change(search, { target: { value: '法务' } })
    fireEvent.click(screen.getByRole('button', { name: i18n.t('matters.tags.styleToggle') }))
    const colors = screen
      .getAllByRole('button', { pressed: false })
      .filter((button) => button.getAttribute('aria-label')?.length)
    fireEvent.click(colors[colors.length - 1])
    fireEvent.keyDown(search, { key: 'Enter' })
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: i18n.t('matters.actions.removeTag', { tag: '法务' }) })
      ).toBeTruthy()
    )
    fireEvent.keyDown(titleBox(), { key: 'Enter' })
    expect(onCreate.mock.calls[0][0].tags).toEqual(['法务'])
    const styleWrites = () =>
      fetchMock.mock.calls.filter(([url]) => String(url).includes('/matters/tags/'))
    expect(styleWrites()).toHaveLength(0)
    await onCreate.mock.calls[0][1]()
    expect(styleWrites()).toHaveLength(1)
    expect(String(styleWrites()[0][0])).toContain(encodeURIComponent('法务'))
  })

  test('选了「打开已有事项」之后草稿清掉，下次新建是空白', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => okResponse([candidate]))
    )
    const onUseExisting = vi.fn()
    const element = (open: boolean) => (
      <MatterCreateDialog
        open={open}
        onClose={vi.fn()}
        onCreate={vi.fn()}
        onUseExisting={onUseExisting}
      />
    )
    const view = render(element(true))
    fireEvent.change(titleBox(), { target: { value: '续签合同' } })
    fireEvent.click(await screen.findByRole('button', { name: /打开已有事项/ }))
    await waitFor(() => expect(onUseExisting).toHaveBeenCalledTimes(1))
    view.rerender(element(false))
    await new Promise((resolve) => setTimeout(resolve, 0))
    view.rerender(element(true))
    expect(titleBox().value).toBe('')
    expect(screen.queryByText(/已恢复上次没写完的草稿/)).toBeNull()
  })

  test('「打开已有事项」失败时草稿留着', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => okResponse([candidate]))
    )
    const element = (open: boolean) => (
      <MatterCreateDialog
        open={open}
        onClose={vi.fn()}
        onCreate={vi.fn()}
        onUseExisting={() => Promise.reject(new Error('down'))}
      />
    )
    const view = render(element(true))
    fireEvent.change(titleBox(), { target: { value: '续签合同' } })
    fireEvent.click(await screen.findByRole('button', { name: /打开已有事项/ }))
    await new Promise((resolve) => setTimeout(resolve, 0))
    view.rerender(element(false))
    view.rerender(element(true))
    expect(titleBox().value).toBe('续签合同')
  })

  test('重复候选出现、消失都在表单下方，标题下的固定行只说有几个', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => okResponse([candidate]))
    )
    render(<MatterCreateDialog open onClose={vi.fn()} onCreate={vi.fn()} />)
    const note = titleBox().closest('div')!.querySelector('[aria-live]')!
    fireEvent.change(titleBox(), { target: { value: '续签合同' } })
    await waitFor(() => expect(note.textContent).toBe('可能已有 1 个类似的事项，在表单下方'))
    const block = screen.getByRole('region', { name: '可能已有这些事项' })
    const goal = screen.getByRole('textbox', { name: '目标' })
    // 区块排在所有字段之后：它出现或消失都不会把正在填的字段顶下去。
    expect(goal.compareDocumentPosition(block) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })
})

function source(overrides: Partial<React.ComponentProps<typeof MatterCreateDialog>['source'] & object> = {}) {
  return {
    internalId: 42856,
    threadId: 'thread-1',
    subject: '[External] Vendor launch',
    sender: 'Alex',
    receivedAt: '2026-08-09T10:00:00-07:00',
    threadCount: 3,
    ...overrides
  }
}
