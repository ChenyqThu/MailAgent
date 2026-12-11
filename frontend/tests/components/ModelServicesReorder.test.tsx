// @vitest-environment happy-dom

import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type * as DndCore from '@dnd-kit/core'

// happy-dom 没有布局，拖不起来；直接拿 onDragEnd 来触发松手。
const dnd = vi.hoisted(() => ({ end: (_active: string, _over: string): void => {} }))
vi.mock('@dnd-kit/core', async (importOriginal) => ({
  ...(await importOriginal<typeof DndCore>()),
  DndContext: ({
    children,
    onDragEnd
  }: {
    children: React.ReactNode
    onDragEnd: (event: unknown) => void
  }) => {
    dnd.end = (active, over) => onDragEnd({ active: { id: active }, over: { id: over } })
    return children
  }
}))

import i18n from '@shared/i18n'
import { ModelServicesSection } from '@shared/components/settings/providers/ModelServicesSection'
import { __resetDeferredCommits } from '@shared/lib/deferredCommit'
import { useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

let order: string[]
let reorders: string[][]
let settleReorder: (ok: boolean) => void

const summary = (id: string): object => ({
  id,
  protocol: 'openai',
  displayName: id,
  baseUrl: '',
  headerNames: [],
  enabled: true,
  hasKey: true,
  isDefault: false
})

const json = (status: number, body: object): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })

beforeEach(() => {
  order = ['a', 'b', 'c']
  reorders = []
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith('/llm/providers/reorder')) {
      const { ids } = JSON.parse(String(init?.body)) as { ids: string[] }
      reorders.push(ids)
      const ok = await new Promise<boolean>((resolve) => (settleReorder = resolve))
      if (!ok) return json(500, { status: 'error', error: { code: 'E_TEST', message: 'nope' } })
      order = ids
      return json(200, { status: 'success', data: {} })
    }
    const data = url.endsWith('/llm/providers')
      ? { providers: order.map(summary), version: 1 }
      : { models: [], enabledModels: [] }
    return json(200, { status: 'success', data })
  })
})

afterEach(() => {
  cleanup()
  __resetDeferredCommits()
  useToastStore.setState({ items: [] })
  vi.unstubAllGlobals()
})

function shown(): string[] {
  return screen
    .getAllByLabelText(/^拖动排序 /)
    .map((el) => el.getAttribute('aria-label')!.replace('拖动排序 ', ''))
}

async function mount(): Promise<void> {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  render(
    <QueryClientProvider client={client}>
      <ModelServicesSection />
    </QueryClientProvider>
  )
  await screen.findByLabelText('拖动排序 a')
}

test('松手当下就是新顺序，保存后不变', async () => {
  await mount()
  act(() => dnd.end('a', 'c'))
  expect(shown()).toEqual(['b', 'c', 'a'])
  await waitFor(() => expect(reorders).toEqual([['b', 'c', 'a']]))
  settleReorder(true)
  await waitFor(() => expect(order).toEqual(['b', 'c', 'a']))
  expect(shown()).toEqual(['b', 'c', 'a'])
})

test('保存失败 → 回到原来的顺序并说明', async () => {
  await mount()
  act(() => dnd.end('a', 'c'))
  await waitFor(() => expect(reorders).toHaveLength(1))
  settleReorder(false)
  await waitFor(() => expect(shown()).toEqual(['a', 'b', 'c']))
  expect(useToastStore.getState().items.map((x) => x.title)).toEqual([
    '未能保存服务商顺序，已恢复原来的顺序'
  ])
})

test('正在删除的服务商也带着位置一起保存，撤销后不会跑到最后', async () => {
  await mount()
  fireEvent.click(screen.getByLabelText('配置 b'))
  fireEvent.click(within(await screen.findByRole('dialog')).getByLabelText('删除 b'))
  expect(shown()).toEqual(['a', 'c'])
  act(() => dnd.end('c', 'a'))
  await waitFor(() => expect(reorders).toEqual([['c', 'a', 'b']]))
  settleReorder(true)
})
