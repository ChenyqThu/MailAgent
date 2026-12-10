// @vitest-environment happy-dom

// 今日页和事项看板共用的信号处理：立即生效、立即提交，提示上带「撤销」；失败时放回列表并
// 说明原因。撤销 = 调后端的 reopen。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { act, cleanup, renderHook, waitFor } from '@testing-library/react'

import type { MatterAttentionListResponse } from '@shared/api/types/matter'
import {
  globalAttentionKey,
  matterAttentionKey,
  useAttentionAction,
  useGlobalAttention
} from '@shared/components/matters/hooks'
import i18n from '@shared/i18n'
import { __resetToastStore, undoLatestToast, useToastStore } from '@shared/state/toast'

await i18n.changeLanguage('zh-CN')

const MATTER_ID = 'MAT-0001'

interface Call {
  path: string
  body: Record<string, unknown>
}

/** 一个最小的服务端：open 列表 + 处理 / 撤销。`fail` 按「动作:信号」指定错误码。 */
function stubServer(open: number[]): { calls: Call[]; fail: Map<string, string>; open: number[] } {
  const server = { calls: [] as Call[], fail: new Map<string, string>(), open: [...open] }
  const reply = (body: unknown, status = 200): Response =>
    new Response(JSON.stringify({ schema_version: 1, ...(body as object) }), { status })
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: unknown, init?: RequestInit) => {
      const path = String(input).split('/api')[1] ?? String(input)
      if (init?.method !== 'POST') {
        return reply({ status: 'success', data: { items: server.open.map(signalOf) } })
      }
      server.calls.push({ path, body: JSON.parse(String(init.body)) as Record<string, unknown> })
      const [, id, action] = /attention\/(\d+)\/(\w+)/.exec(path) ?? []
      const code = server.fail.get(`${action}:${id}`)
      if (code !== undefined) {
        if (code === 'E_NETWORK') throw new TypeError('fetch failed')
        return reply({ status: 'error', error: { code, message: 'raw server message' } }, 409)
      }
      const signalId = Number(id)
      server.open =
        action === 'reopen'
          ? [...server.open, signalId].sort()
          : server.open.filter((value) => value !== signalId)
      return reply({
        status: 'success',
        data: { event_ids: [1], signal: { ...signalOf(signalId), state: action } }
      })
    })
  )
  return server
}

const signalOf = (id: number): Record<string, unknown> => ({
  id,
  matter_id: 1,
  kind: 'run_failed',
  state: 'open',
  why: `原因 ${id}`,
  matter: { public_id: MATTER_ID, title: 'Launch' }
})

function setup(open: number[]) {
  const server = stubServer(open)
  const client = new QueryClient({
    defaultOptions: { mutations: { retry: false }, queries: { retry: false } }
  })
  const wrapper = ({ children }: { children: React.ReactNode }): React.ReactElement => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  )
  const hook = renderHook(() => ({ list: useGlobalAttention(), action: useAttentionAction() }), {
    wrapper
  })
  const listed = (): Array<number | undefined> =>
    (hook.result.current.list.data?.items ?? []).map((item) => item.id)
  return { server, client, hook, listed }
}

const toasts = () => useToastStore.getState().items

beforeEach(() => __resetToastStore())
afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('信号处理 · 撤销', () => {
  test.each([
    ['resolved', 'resolve', '已标为已处理'],
    ['snoozed', 'snooze', '已稍后提醒 · 3 天后重新出现'],
    ['dismissed', 'dismiss', '已忽略 · 同类情况再发生时仍会提醒']
  ] as const)('%s：立即提交，提示写明是哪一条，撤销调 reopen', async (action, verb, title) => {
    const { server, hook, listed } = setup([11, 12])
    await waitFor(() => expect(listed()).toEqual([11, 12]))

    act(() => hook.result.current.action.mutate({ matterId: MATTER_ID, signalId: 11, action }))
    await waitFor(() => expect(toasts()).toHaveLength(1))
    expect(server.calls.map((call) => call.path)).toEqual([
      `/matters/${MATTER_ID}/attention/11/${verb}`
    ])
    expect(toasts()[0]).toMatchObject({ title, detail: '原因 11', ttlMs: 8000 })
    expect(listed()).toEqual([12])

    act(() => void undoLatestToast())
    await waitFor(() => expect(listed()).toEqual([11, 12]))
    expect(server.calls[1]?.path).toBe(`/matters/${MATTER_ID}/attention/11/reopen`)
    await waitFor(() => expect(toasts().map((toast) => toast.title)).toEqual(['已撤销']))
  })

  test('连续处理两条，各有各的撤销；撤销前一条不动后一条', async () => {
    const { server, hook, listed } = setup([11, 12, 13])
    await waitFor(() => expect(listed()).toEqual([11, 12, 13]))
    act(() => {
      hook.result.current.action.mutate({ matterId: MATTER_ID, signalId: 11, action: 'resolved' })
      hook.result.current.action.mutate({ matterId: MATTER_ID, signalId: 12, action: 'dismissed' })
    })
    await waitFor(() => expect(toasts()).toHaveLength(2))
    expect(listed()).toEqual([13])

    act(() => {
      const first = toasts().find((toast) => toast.detail === '原因 11')
      useToastStore.getState().runAction(first?.id ?? -1)
    })
    await waitFor(() => expect(listed()).toEqual([11, 13]))
    expect(server.calls.at(-1)?.path).toContain('/attention/11/reopen')
  })

  test('🔴 同主题已有更新的信号：说明原因，不把旧的那条放回来', async () => {
    const { server, client, hook, listed } = setup([11])
    await waitFor(() => expect(listed()).toEqual([11]))
    const seen: number[][] = []
    client.getQueryCache().subscribe(() => {
      const data = client.getQueryData<MatterAttentionListResponse>(globalAttentionKey())
      seen.push((data?.items ?? []).map((item) => item.id as number))
    })
    act(() =>
      hook.result.current.action.mutate({ matterId: MATTER_ID, signalId: 11, action: 'dismissed' })
    )
    await waitFor(() => expect(toasts()).toHaveLength(1))
    seen.length = 0

    server.open = [14]
    server.fail.set('reopen:11', 'E_CONFLICT')
    act(() => void undoLatestToast())
    await waitFor(() => expect(listed()).toEqual([14]))
    expect(toasts()[0]).toMatchObject({
      variant: 'error',
      title: '没能撤销',
      detail: '同一件事已经有一条更新的提醒，旧的这条不再恢复。'
    })
    expect(seen.some((ids) => ids.includes(11))).toBe(false)
  })

  test('撤销时连不上后台：说明没撤销成功', async () => {
    const { server, hook, listed } = setup([11])
    await waitFor(() => expect(listed()).toEqual([11]))
    act(() =>
      hook.result.current.action.mutate({ matterId: MATTER_ID, signalId: 11, action: 'resolved' })
    )
    await waitFor(() => expect(toasts()).toHaveLength(1))
    server.fail.set('reopen:11', 'E_NETWORK')
    act(() => void undoLatestToast())
    await waitFor(() =>
      expect(toasts()[0]).toMatchObject({ title: '没能撤销', detail: i18n.t('errors.network') })
    )
  })
})

describe('信号处理 · 失败', () => {
  test('🔴 连续处理两条都失败：每条都有提示，都放回列表；重试用原来的参数（含理由）', async () => {
    const { server, hook, listed } = setup([11, 12])
    await waitFor(() => expect(listed()).toEqual([11, 12]))
    server.fail.set('resolve:11', 'E_NETWORK').set('dismiss:12', 'E_NETWORK')
    act(() => {
      hook.result.current.action.mutate({ matterId: MATTER_ID, signalId: 11, action: 'resolved' })
      hook.result.current.action.mutate({
        matterId: MATTER_ID,
        signalId: 12,
        action: 'dismissed',
        reason: '下周再说'
      })
    })
    await waitFor(() =>
      expect(toasts().map((toast) => toast.title)).toEqual([
        '「标为已处理」没成功 · 这条已放回列表',
        '「忽略」没成功 · 这条已放回列表'
      ])
    )
    expect(toasts()[0]?.detail).toBe(i18n.t('errors.network'))
    await waitFor(() => expect(listed()).toEqual([11, 12]))

    server.fail.clear()
    act(() => useToastStore.getState().runAction(toasts()[1]!.id))
    await waitFor(() => expect(listed()).toEqual([11]))
    expect(server.calls.at(-1)).toMatchObject({ body: { reason: '下周再说' } })
  })

  test('事项详情那份缓存同样移除、同样放回', async () => {
    const { server, client, hook } = setup([11])
    const key = matterAttentionKey(MATTER_ID)
    client.setQueryData(key, { items: [signalOf(11)] })
    const ids = (): unknown[] =>
      (client.getQueryData<MatterAttentionListResponse>(key)?.items ?? []).map((item) => item.id)
    const seen: unknown[][] = []
    client.getQueryCache().subscribe(() => seen.push(ids()))
    server.fail.set('snooze:11', 'E_NETWORK')
    act(() =>
      hook.result.current.action.mutate({ matterId: MATTER_ID, signalId: 11, action: 'snoozed' })
    )
    await waitFor(() => expect(toasts()).toHaveLength(1))
    expect(seen).toContainEqual([])
    expect(ids()).toEqual([11])
  })
})
