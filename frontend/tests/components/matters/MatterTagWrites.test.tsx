// @vitest-environment happy-dom
//
// 标签管理里改样式、改名，以及标签选择器的连续勾选。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'

import type { MatterTagDefinition } from '@shared/api/types/matter'

const { renameTag, setTagStyle } = vi.hoisted(() => ({ renameTag: vi.fn(), setTagStyle: vi.fn() }))

vi.mock('@shared/components/matters/hooks', () => ({
  useMattersApi: () => ({ deleteTag: vi.fn(), renameTag, setTagStyle })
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
    const input = screen.getByDisplayValue('客户')
    fireEvent.change(input, { target: { value: '大客户' } })
    fireEvent.keyDown(input, { key: 'Enter' })

    await waitFor(() =>
      expect(screen.getByDisplayValue<HTMLInputElement>('大客户').disabled).toBe(true)
    )
    expect(screen.getByDisplayValue<HTMLInputElement>('法务').disabled).toBe(false)
    expect(useMatterWorkspace.getState().query.tags).toEqual(['大客户'])

    await act(async () => land())
    await waitFor(() => expect(toasts()).toEqual(['已把「客户」改名为「大客户」']))
    expect(screen.getByDisplayValue<HTMLInputElement>('大客户').disabled).toBe(false)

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

  test('改成已有的名字等于合并：不给撤销（撤销会把原来就叫这个名字的事项一起改走）', async () => {
    const store = useMatterWorkspace.getState()
    store.setQuery({ ...store.query, tags: ['法务', '客户'] })
    const input = screen.getByDisplayValue('客户')
    fireEvent.change(input, { target: { value: '法务' } })
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(toasts()).toEqual(['已把「客户」改名为「法务」']))
    expect(useToastStore.getState().items[0].action).toBeUndefined()
    expect(useMatterWorkspace.getState().query.tags).toEqual(['法务'])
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
    expect(screen.getByDisplayValue<HTMLInputElement>('客户').disabled).toBe(false)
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
