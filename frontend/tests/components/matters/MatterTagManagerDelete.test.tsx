// @vitest-environment happy-dom
//
// 删除标签（matters_list-15）：服务端没有反向接口，所以走延迟提交 —— 标签立即从管理列表和
// 标签选择器里消失，提示写清影响几个事项并带「撤销」，窗口结束才真正删除。标签按名字识别，
// 窗口内又用到同一个名字时要先把删除提交掉，否则到期的删除会连新的那个一起删。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query'

import type { MatterTagDefinition } from '@shared/api/types/matter'

const { deleteTag, renameTag } = vi.hoisted(() => ({ deleteTag: vi.fn(), renameTag: vi.fn() }))

vi.mock('@shared/components/matters/hooks', () => ({
  useMattersApi: () => ({ deleteTag, renameTag, setTagStyle: vi.fn() })
}))

import i18n from '@shared/i18n'
import { MatterTagManagerModal } from '@shared/components/matters/MatterTagManagerModal'
import { MatterTagPicker } from '@shared/components/matters/MatterTagPicker'
import { MATTER_TAG_HIDE_SCOPE, MATTER_TAGS_QUERY_KEY } from '@shared/components/matters/matterTags'
import {
  __resetDeferredCommits,
  flushDeferredCommits,
  isDeferredHidden
} from '@shared/lib/deferredCommit'
import { __resetToastStore, undoLatestToast, useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

const makeTag = (name: string, usage_count: number): MatterTagDefinition =>
  ({ name, color: '--c-accent', shape: 'circle', usage_count }) as unknown as MatterTagDefinition

/** 服务端此刻的标签。 */
let server: MatterTagDefinition[] = []
const onCreate = vi.fn()

function Harness(): React.ReactElement {
  const { data = [] } = useQuery({
    queryKey: MATTER_TAGS_QUERY_KEY,
    queryFn: () => Promise.resolve({ items: [...server] }),
    select: (value) => value.items
  })
  return (
    <>
      <MatterTagManagerModal open tags={data} onOpenChange={() => {}} />
      <MatterTagPicker
        selectedTags={[]}
        tagDefinitions={data}
        onChange={() => {}}
        onCreate={onCreate}
        onManage={() => {}}
      />
    </>
  )
}

async function renderManager(): Promise<void> {
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <Harness />
    </QueryClientProvider>
  )
  await screen.findByRole('button', { name: '删除 客户' })
}

const clickDelete = (name: string): void =>
  void fireEvent.click(screen.getByRole('button', { name: `删除 ${name}` }))
const row = (name: string): HTMLElement | null =>
  screen.queryByRole('button', { name: `删除 ${name}` })
const toasts = (): Array<[string | undefined, string]> =>
  useToastStore.getState().items.map((item) => [item.variant, item.title])
/** 撤销窗口结束（提示到期、关窗走的是同一条提交路径）。 */
const endUndoWindow = (): Promise<void> => act(async () => flushDeferredCommits())

beforeEach(() => {
  __resetToastStore()
  __resetDeferredCommits()
  server = [makeTag('客户', 3), makeTag('草稿', 0)]
  onCreate.mockReset()
  renameTag.mockReset().mockResolvedValue({})
  deleteTag.mockReset().mockImplementation(async (name: string) => {
    server = server.filter((item) => item.name !== name)
    return { affected_count: 3 }
  })
})

afterEach(() => {
  cleanup()
})

describe('标签管理 —— 删除后 8 秒内可撤销', () => {
  test('点删除：不弹确认，行立即消失，提示点名标签、写清影响几个事项；请求还没发出', async () => {
    await renderManager()
    clickDelete('客户')
    expect(screen.queryByRole('alertdialog')).toBeNull()
    expect(row('客户')).toBeNull()
    expect(row('草稿')).not.toBeNull()
    expect(toasts()).toEqual([['success', '已删除标签「客户」，会从 3 个事项上移除']])
    expect(useToastStore.getState().items[0].action?.kind).toBe('undo')
    expect(deleteTag).not.toHaveBeenCalled()
  })

  test('没有事项用到的标签：不说「从 0 个事项上移除」', async () => {
    await renderManager()
    clickDelete('草稿')
    expect(toasts()).toEqual([['success', '已删除标签「草稿」']])
  })

  test('撤销：行放回，不再删除', async () => {
    await renderManager()
    clickDelete('客户')
    act(() => void undoLatestToast())
    expect(row('客户')).not.toBeNull()
    await endUndoWindow()
    expect(deleteTag).not.toHaveBeenCalled()
  })

  test('窗口结束：真正删除，行不会闪回来', async () => {
    await renderManager()
    clickDelete('客户')
    await endUndoWindow()
    expect(deleteTag).toHaveBeenCalledTimes(1)
    expect(deleteTag.mock.calls[0][0]).toBe('客户')
    expect(row('客户')).toBeNull()
    expect(toasts()).toEqual([])
  })

  // react-query 在重拉完成后的下一个宏任务才通知组件，标签又是经 props 传进来的：隐藏解除得
  // 早一步，就会用旧的标签列表再画一帧。
  test('窗口结束到重拉落地之间，删掉的行一帧也不会重新出现', async () => {
    await renderManager()
    clickDelete('客户')
    let reappeared = false
    const observer = new MutationObserver(() => {
      if (row('客户') !== null) reappeared = true
    })
    observer.observe(document.body, { childList: true, subtree: true })
    flushDeferredCommits()
    await waitFor(() => expect(isDeferredHidden(MATTER_TAG_HIDE_SCOPE, '客户')).toBe(false))
    await waitFor(() => expect(row('客户')).toBeNull())
    observer.disconnect()
    expect(reappeared).toBe(false)
  })

  test('删除失败：行放回，说明没删掉和原因', async () => {
    deleteTag.mockRejectedValue(Object.assign(new Error('offline'), { code: 'E_NETWORK' }))
    await renderManager()
    clickDelete('客户')
    await endUndoWindow()
    expect(row('客户')).not.toBeNull()
    expect(toasts()).toEqual([['error', '标签没删掉，已放回列表']])
    expect(useToastStore.getState().items[0].detail).toBe(i18n.t('errors.network'))
  })

  test('到期时标签已经不存在（窗口内从最后一个事项上摘掉了）：不报失败', async () => {
    deleteTag.mockImplementation(async () => {
      server = server.filter((item) => item.name !== '客户')
      throw Object.assign(new Error('tag 客户 not found'), { code: 'E_NOT_FOUND' })
    })
    await renderManager()
    clickDelete('客户')
    await endUndoWindow()
    expect(row('客户')).toBeNull()
    expect(toasts()).toEqual([])
  })

  test('窗口内把别的标签改成刚删掉的名字：先提交删除，再改名', async () => {
    await renderManager()
    clickDelete('客户')
    fireEvent.change(screen.getByDisplayValue('草稿'), { target: { value: '客户' } })
    fireEvent.click(screen.getByRole('button', { name: '重命名 草稿' }))
    await waitFor(() => expect(renameTag).toHaveBeenCalledTimes(1))
    expect(renameTag.mock.calls[0].slice(0, 2)).toEqual(['草稿', '客户'])
    expect(deleteTag).toHaveBeenCalledTimes(1)
    expect(deleteTag.mock.invocationCallOrder[0]).toBeLessThan(
      renameTag.mock.invocationCallOrder[0]
    )
  })

  test('标签选择器：窗口内不再列出；重新创建同名标签时先提交删除', async () => {
    await renderManager()
    clickDelete('客户')
    fireEvent.click(screen.getByRole('button', { name: '标签', hidden: true }))
    const search = await screen.findByPlaceholderText('搜索或创建标签')
    fireEvent.change(search, { target: { value: '客户' } })
    fireEvent.click(await screen.findByText('创建标签「客户」'))
    await waitFor(() => expect(onCreate).toHaveBeenCalledTimes(1))
    expect(onCreate.mock.calls[0][0]).toBe('客户')
    expect(deleteTag.mock.invocationCallOrder[0]).toBeLessThan(onCreate.mock.invocationCallOrder[0])
  })

  test('英文文案按单复数变化，撇号不被当成转义', () => {
    const en = i18n.getFixedT('en-US')
    const deleted = (count: number): string =>
      en('matters.tags.deletedDetail', { name: 'Client', count })
    expect(deleted(0)).toBe('Deleted tag “Client”')
    expect(deleted(1)).toBe('Deleted tag “Client”. It will be removed from 1 matter.')
    expect(deleted(3)).toBe('Deleted tag “Client”. It will be removed from 3 matters.')
    expect(en('matters.tags.deleteFailed')).toBe("Couldn't delete the tag. It's back in the list.")
    expect(en('undo.windowHint', { seconds: 8 })).toBe('Undo within 8 seconds')
  })
})

describe('标签管理 —— 点外面关闭', () => {
  /** Radix 在弹窗挂稳之后再晚一拍才开始监听「点外面」。 */
  const radixReady = (): Promise<void> =>
    act(() => new Promise<void>((resolve) => setTimeout(resolve, 20)))
  const clickOutside = (): void => {
    fireEvent.pointerDown(document.body)
    fireEvent.click(document.body)
  }
  const renderAlone = (): ReturnType<typeof vi.fn> => {
    const onOpenChange = vi.fn()
    render(
      <QueryClientProvider client={new QueryClient()}>
        <MatterTagManagerModal open tags={[makeTag('客户', 3)]} onOpenChange={onOpenChange} />
      </QueryClientProvider>
    )
    return onOpenChange
  }

  test('改了名又改回原名：没有改动，点外面照常关', async () => {
    const onOpenChange = renderAlone()
    await radixReady()
    const input = screen.getByDisplayValue('客户')
    fireEvent.change(input, { target: { value: '客户 A' } })
    fireEvent.change(input, { target: { value: '客户' } })
    clickOutside()
    expect(onOpenChange).toHaveBeenCalledWith(false)
  })

  test('名字确实改了：点外面不关', async () => {
    const onOpenChange = renderAlone()
    await radixReady()
    fireEvent.change(screen.getByDisplayValue('客户'), { target: { value: '客户 A' } })
    clickOutside()
    expect(onOpenChange).not.toHaveBeenCalledWith(false)
  })
})
