// @vitest-environment happy-dom
//
// 标签管理里改样式、改名，以及标签选择器的连续勾选。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'

import type { MatterTagDefinition } from '@shared/api/types/matter'

const { deleteTag, renameTag, setTagStyle } = vi.hoisted(() => ({
  deleteTag: vi.fn(),
  renameTag: vi.fn(),
  setTagStyle: vi.fn()
}))

vi.mock('@shared/components/matters/hooks', () => ({
  useMattersApi: () => ({ deleteTag, renameTag, setTagStyle })
}))

import i18n from '@shared/i18n'
import { MatterTagManagerModal } from '@shared/components/matters/MatterTagManagerModal'
import { MatterTagPicker } from '@shared/components/matters/MatterTagPicker'
import { MATTER_TAGS_QUERY_KEY } from '@shared/components/matters/matterTags'
import {
  resetMatterWorkspace,
  useMatterWorkspace
} from '@shared/components/matters/matterWorkspaceStore'
import { __resetToastStore, useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

const makeTag = (name: string): MatterTagDefinition =>
  ({ name, color: '--c-accent', shape: 'circle', usage_count: 1 }) as MatterTagDefinition
const toasts = (): string[] => useToastStore.getState().items.map((item) => item.title)

beforeEach(() => {
  __resetToastStore()
  resetMatterWorkspace()
  renameTag.mockReset().mockResolvedValue({})
  setTagStyle.mockReset()
})
afterEach(cleanup)

describe('标签管理', () => {
  const onOpenChange = vi.fn()
  let server: MatterTagDefinition[] = []

  function Harness(): React.ReactElement {
    const { data = [] } = useQuery({
      queryKey: MATTER_TAGS_QUERY_KEY,
      queryFn: async () => ({ items: [...server] }),
      select: (value) => value.items
    })
    return <MatterTagManagerModal open tags={data} onOpenChange={onOpenChange} />
  }

  beforeEach(async () => {
    onOpenChange.mockReset()
    server = [makeTag('客户'), makeTag('法务')]
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <Harness />
      </QueryClientProvider>
    )
    await screen.findByDisplayValue('客户')
  })

  const styleButton = (name: string): HTMLButtonElement =>
    screen.getByRole('button', { name: i18n.t('matters.tags.style', { name }), hidden: true })
  const shape = (name: string): HTMLElement =>
    screen.getByRole('button', { name: i18n.t(`matters.tags.shapes.${name}`) })

  test('改样式：返回之前就变了，别的标签不锁；连改几次按顺序写；成功不弹提示', async () => {
    const landed: Array<() => void> = []
    setTagStyle.mockImplementation(
      (name: string, style: object) =>
        new Promise((resolve) =>
          landed.push(() => {
            server = server.map((tag) => (tag.name === name ? { ...tag, ...style } : tag))
            resolve({})
          })
        )
    )
    fireEvent.click(styleButton('客户'))
    fireEvent.click(shape('square'))
    await waitFor(() => expect(shape('square').getAttribute('aria-pressed')).toBe('true'))
    fireEvent.click(shape('diamond'))
    await waitFor(() => expect(shape('diamond').getAttribute('aria-pressed')).toBe('true'))
    expect(styleButton('法务').disabled).toBe(false)
    expect(setTagStyle).toHaveBeenCalledTimes(1)

    await act(async () => landed[0]())
    await waitFor(() => expect(setTagStyle).toHaveBeenCalledTimes(2))
    expect(setTagStyle.mock.calls[1][1]).toMatchObject({ shape: 'diamond' })
    await act(async () => landed[1]())
    expect(shape('diamond').getAttribute('aria-pressed')).toBe('true')
    expect(toasts()).toEqual([])
  })

  test('改样式失败：换回原来的并说明', async () => {
    setTagStyle.mockRejectedValue(new Error('down'))
    fireEvent.click(styleButton('客户'))
    fireEvent.click(shape('square'))
    await waitFor(() => expect(toasts()).toEqual(['标签样式没有保存']))
    expect(shape('circle').getAttribute('aria-pressed')).toBe('true')
  })

  test('改名后清单筛选里的旧名跟着换', async () => {
    const store = useMatterWorkspace.getState()
    store.setQuery({ ...store.query, tags: ['客户'] })
    const input = screen.getByDisplayValue('客户')
    fireEvent.change(input, { target: { value: '大客户' } })
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(renameTag).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(useMatterWorkspace.getState().query.tags).toEqual(['大客户']))
  })

  test('改名：返回之前就换了，筛选跟着换，只锁这一行；成功后能撤销', async () => {
    let land: () => void = () => {}
    renameTag.mockImplementation(
      (name: string, nextName: string) =>
        new Promise((resolve) => {
          land = () => {
            server = server.map((tag) => (tag.name === name ? { ...tag, name: nextName } : tag))
            resolve({})
          }
        })
    )
    const store = useMatterWorkspace.getState()
    store.setQuery({ ...store.query, tags: ['客户'] })
    const input = screen.getByDisplayValue<HTMLInputElement>('客户')
    fireEvent.change(input, { target: { value: '大客户' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    // 提交期间只读，不禁用：同一个输入框留在原地，焦点不丢。
    await waitFor(() =>
      expect(screen.getByDisplayValue<HTMLInputElement>('大客户').readOnly).toBe(true)
    )
    expect(screen.getByDisplayValue('大客户')).toBe(input)
    expect(input.getAttribute('aria-busy')).toBe('true')
    expect(screen.getByDisplayValue<HTMLInputElement>('法务').readOnly).toBe(false)
    expect(useMatterWorkspace.getState().query.tags).toEqual(['大客户'])

    await act(async () => land())
    await waitFor(() => expect(toasts()).toEqual(['已把「客户」改名为「大客户」']))
    expect(screen.getByDisplayValue('大客户')).toBe(input)
    expect(input.readOnly).toBe(false)

    renameTag.mockImplementation(async (name: string, nextName: string) => {
      server = server.map((tag) => (tag.name === name ? { ...tag, name: nextName } : tag))
      return {}
    })
    act(() => useToastStore.getState().items[0].action?.onClick())
    await waitFor(() => expect(renameTag).toHaveBeenCalledTimes(2))
    expect(renameTag.mock.calls[1].slice(0, 2)).toEqual(['大客户', '客户'])
    await waitFor(() => expect(useMatterWorkspace.getState().query.tags).toEqual(['客户']))
    expect(await screen.findByDisplayValue('客户')).toBeTruthy()
  })

  test('改成已有的名字：先确认合并（焦点在取消上），确认后才写，不给撤销', async () => {
    const store = useMatterWorkspace.getState()
    store.setQuery({ ...store.query, tags: ['法务', '客户'] })
    const input = screen.getByDisplayValue('客户')
    fireEvent.change(input, { target: { value: '法务' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(renameTag).not.toHaveBeenCalled()
    expect(
      screen.getByText('「法务」已存在。合并后，「客户」的 1 个事项会改用「法务」，此操作不能撤销')
    ).toBeTruthy()
    expect(screen.getByRole('alertdialog')).toBeTruthy()
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole('button', { name: '取消' }))
    )
    fireEvent.click(screen.getByRole('button', { name: '合并到「法务」' }))
    await waitFor(() => expect(toasts()).toEqual(['已把「客户」合并进「法务」']))
    expect(renameTag.mock.calls[0].slice(0, 2)).toEqual(['客户', '法务'])
    expect(useToastStore.getState().items[0].action).toBeUndefined()
    expect(useMatterWorkspace.getState().query.tags).toEqual(['法务'])
  })

  test('合并确认里按 Esc 取消：不写，名字留着可以接着改', async () => {
    const input = screen.getByDisplayValue<HTMLInputElement>('客户')
    fireEvent.change(input, { target: { value: '法务' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.keyDown(screen.getByRole('button', { name: '合并到「法务」' }), { key: 'Escape' })
    expect(screen.queryByRole('button', { name: '合并到「法务」' })).toBeNull()
    expect(renameTag).not.toHaveBeenCalled()
    expect(onOpenChange).not.toHaveBeenCalled()
    expect(input.value).toBe('法务')
    await waitFor(() => expect(document.activeElement).toBe(input))
  })

  test('新建标签：不用先挂到事项上', async () => {
    setTagStyle.mockImplementation(async (name: string) => {
      server = [...server, { ...makeTag(name), usage_count: 0 }]
      return {}
    })
    const input = screen.getByRole('textbox', { name: '新建标签' })
    fireEvent.change(input, { target: { value: '#预算' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() =>
      expect(setTagStyle).toHaveBeenCalledWith(
        '预算',
        { color: '--c-accent', shape: 'circle' },
        expect.anything()
      )
    )
    expect(await screen.findByDisplayValue('预算')).toBeTruthy()
    expect(input).toHaveProperty('value', '')
  })

  test('新建一个刚删掉、还在撤销窗口里的名字：先把删除提交掉再建', async () => {
    deleteTag.mockReset().mockImplementation(async (name: string) => {
      server = server.filter((tag) => tag.name !== name)
      return {}
    })
    setTagStyle.mockImplementation(async (name: string) => {
      server = [...server, { ...makeTag(name), usage_count: 0 }]
      return {}
    })
    fireEvent.click(
      screen.getByRole('button', { name: i18n.t('matters.tags.delete', { name: '法务' }) })
    )
    await waitFor(() => expect(screen.queryByDisplayValue('法务')).toBeNull())
    const input = screen.getByRole('textbox', { name: '新建标签' })
    fireEvent.change(input, { target: { value: '法务' } })
    expect(screen.queryByText('「法务」已经有了')).toBeNull()
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(setTagStyle).toHaveBeenCalledTimes(1))
    expect(deleteTag).toHaveBeenCalledTimes(1)
    expect(deleteTag.mock.invocationCallOrder[0]).toBeLessThan(
      setTagStyle.mock.invocationCallOrder[0]
    )
    expect(await screen.findByDisplayValue('法务')).toBeTruthy()
  })

  test('已有的名字不重复新建', () => {
    const input = screen.getByRole('textbox', { name: '新建标签' })
    fireEvent.change(input, { target: { value: '法务' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(setTagStyle).not.toHaveBeenCalled()
    expect(screen.getByText('「法务」已经有了')).toBeTruthy()
  })

  test('新名字只在废纸篓的事项上出现：后端报合并，也不给撤销', async () => {
    renameTag.mockResolvedValue({ merged: true })
    const input = screen.getByDisplayValue('客户')
    fireEvent.change(input, { target: { value: '旧项目' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(toasts()).toEqual(['已把「客户」改名为「旧项目」']))
    expect(useToastStore.getState().items[0].action).toBeUndefined()
  })

  test('合并失败：筛选原样保留', async () => {
    renameTag.mockRejectedValue(new Error('down'))
    const store = useMatterWorkspace.getState()
    store.setQuery({ ...store.query, tags: ['法务', '客户'] })
    const input = screen.getByDisplayValue('客户')
    fireEvent.change(input, { target: { value: '法务' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    fireEvent.click(screen.getByRole('button', { name: '合并到「法务」' }))
    await waitFor(() => expect(toasts()).toEqual(['没能把「客户」改名为「法务」']))
    expect(useMatterWorkspace.getState().query.tags).toEqual(['法务', '客户'])
  })

  test('改名失败：名字和筛选都换回原来的，并说明', async () => {
    renameTag.mockRejectedValue(new Error('down'))
    const store = useMatterWorkspace.getState()
    store.setQuery({ ...store.query, tags: ['客户'] })
    const input = screen.getByDisplayValue('客户')
    fireEvent.change(input, { target: { value: '大客户' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(toasts()).toEqual(['没能把「客户」改名为「大客户」']))
    expect(screen.getByDisplayValue<HTMLInputElement>('客户').readOnly).toBe(false)
    expect(useMatterWorkspace.getState().query.tags).toEqual(['客户'])
  })

  test('改名时 Esc 先放弃改名，再按一次才关闭', () => {
    const input = screen.getByDisplayValue<HTMLInputElement>('客户')
    fireEvent.change(input, { target: { value: '大客户' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(input.value).toBe('客户')
    expect(onOpenChange).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })
})

test('还没有标签：说明在哪里加，并且能直接新建', () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MatterTagManagerModal open tags={[]} onOpenChange={vi.fn()} />
    </QueryClientProvider>
  )
  expect(screen.getByText('还没有标签')).toBeTruthy()
  expect(
    screen.getByText('在上面输入名字新建，或在新建事项、事项详情里点「标签」添加。')
  ).toBeTruthy()
  expect(screen.getByRole('textbox', { name: '新建标签' })).toBeTruthy()
})

describe('标签选择器', () => {
  const openPicker = (onChange: (tags: string[]) => void): void => {
    render(
      <MatterTagPicker
        selectedTags={[]}
        tagDefinitions={[makeTag('客户'), makeTag('法务')]}
        onChange={onChange}
        onCreate={vi.fn()}
        onManage={vi.fn()}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: '标签' }))
  }
  const option = (name: string): HTMLButtonElement =>
    screen.getByText(name, { selector: 'button *' }).closest('button')!

  test('连着勾两个：后一次包含前一次，选中状态读得出来', () => {
    const onChange = vi.fn()
    openPicker(onChange)
    fireEvent.click(option('客户'))
    expect(option('客户').getAttribute('aria-pressed')).toBe('true')
    expect(option('法务').getAttribute('aria-pressed')).toBe('false')
    fireEvent.click(option('法务'))
    expect(onChange.mock.calls.map(([tags]) => tags)).toEqual([['客户'], ['客户', '法务']])
  })

  test('输入已有标签的全名按 ↩ 切换它；拼音选字的 ↩ 不算', () => {
    const onChange = vi.fn()
    openPicker(onChange)
    const search = screen.getByPlaceholderText('搜索或创建标签')
    fireEvent.change(search, { target: { value: '客户' } })
    fireEvent.keyDown(search, { key: 'Enter', isComposing: true })
    expect(onChange).not.toHaveBeenCalled()
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(onChange).toHaveBeenLastCalledWith(['客户'])
    fireEvent.keyDown(search, { key: 'Enter' })
    expect(onChange).toHaveBeenLastCalledWith([])
  })
})
