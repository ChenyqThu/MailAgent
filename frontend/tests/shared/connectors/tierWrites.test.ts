import { describe, expect, test, vi } from 'vitest'

import {
  replaceTiers,
  restoreTiers,
  writeTier,
  type TierState,
  type TierStore
} from '../../../src/shared/components/connectors/tierWrites'

type Mode = 'auto' | 'ask' | 'off'

let nextKey = 0

/** 内存里的档位表：没有覆盖时，`_write` 结尾的工具默认先问。 */
function fakeStore(initial: Record<string, Mode | null>): {
  store: TierStore<Mode>
  overrides: Map<string, Mode | null>
  write: ReturnType<typeof vi.fn<(name: string, override: Mode | null) => Promise<void>>>
} {
  const overrides = new Map(Object.entries(initial))
  const stateOf = (name: string, override: Mode | null): TierState<Mode> => ({
    override,
    effective: override ?? (name.endsWith('_write') ? 'ask' : 'auto')
  })
  const write = vi.fn(async (name: string, override: Mode | null): Promise<void> => {
    overrides.set(name, override)
  })
  return {
    overrides,
    write,
    store: {
      key: `test-${nextKey++}`,
      read: async () => new Map([...overrides].map(([name, o]) => [name, stateOf(name, o)])),
      write
    }
  }
}

const timeout = (): Error => Object.assign(new Error('timed out'), { code: 'E_TIMEOUT' })

describe('writeTier', () => {
  test('放宽报错、但服务端其实已经存下 → 收回到原来的档，并把错误抛出去', async () => {
    const { store, overrides, write } = fakeStore({ page_write: null })
    write.mockImplementationOnce(async (name, override) => {
      overrides.set(name, override)
      throw timeout()
    })

    await expect(writeTier(store, 'page_write', 'auto')).rejects.toThrow('timed out')

    expect(overrides.get('page_write')).toBeNull()
  })

  test('收紧报错、但服务端已经存下 → 留在更严格的一档，不改回去', async () => {
    const { store, overrides, write } = fakeStore({ search: null })
    write.mockImplementationOnce(async (name, override) => {
      overrides.set(name, override)
      throw timeout()
    })

    await expect(writeTier(store, 'search', 'off')).rejects.toThrow()

    expect(overrides.get('search')).toBe('off')
    expect(write).toHaveBeenCalledTimes(1)
  })

  test('连着放宽两次都失败 → 收回到服务端原来的档，不停在界面上显示过的中间档', async () => {
    const { store, overrides, write } = fakeStore({ search: 'off' })
    write.mockRejectedValueOnce(timeout())
    write.mockImplementationOnce(async (name, override) => {
      overrides.set(name, override)
      throw timeout()
    })
    const first = writeTier(store, 'search', 'ask')
    const second = writeTier(store, 'search', 'auto')
    await expect(first).rejects.toThrow()
    await expect(second).rejects.toThrow()

    expect(overrides.get('search')).toBe('off')
  })

  test('同一组的写入按点击顺序发出', async () => {
    const { store, overrides, write } = fakeStore({ search: null })
    let release = (): void => undefined
    write.mockImplementationOnce(async (name, override) => {
      await new Promise<void>((resolve) => (release = resolve))
      overrides.set(name, override)
    })
    const first = writeTier(store, 'search', 'ask')
    const second = writeTier(store, 'search', 'off')
    await vi.waitFor(() => expect(write).toHaveBeenCalledTimes(1))
    release()
    await Promise.all([first, second])
    expect(overrides.get('search')).toBe('off')
  })
})

describe('replaceTiers / restoreTiers', () => {
  test('记下每个改过的工具，原来没设过档的也在内；撤销后完全还原', async () => {
    const { store, overrides } = fakeStore({ a: 'off', b_write: null, c: 'auto' })
    const { changes } = await replaceTiers(store, async () => {
      for (const name of overrides.keys()) overrides.set(name, 'auto')
    })
    expect(changes.map((c) => [c.name, c.before.override])).toEqual([
      ['a', 'off'],
      ['b_write', null]
    ])

    const outcome = await restoreTiers(store, changes)
    expect(outcome).toMatchObject({ restored: 2, failed: [] })
    expect(Object.fromEntries(overrides)).toEqual({ a: 'off', b_write: null, c: 'auto' })
  })

  test('读不到当前档位就不执行，免得改完没法撤销', async () => {
    const { store } = fakeStore({ a: 'off' })
    const run = vi.fn()
    await expect(
      replaceTiers({ ...store, read: () => Promise.reject(new Error('offline')) }, run)
    ).rejects.toThrow('offline')
    expect(run).not.toHaveBeenCalled()
  })

  test('批量放宽报错、但已经落了一部分 → 放宽了的收回，收紧了的保留', async () => {
    const { store, overrides } = fakeStore({ a: 'off', b: null })
    await expect(
      replaceTiers(store, async () => {
        overrides.set('a', 'auto')
        overrides.set('b', 'ask')
        throw timeout()
      })
    ).rejects.toThrow()
    expect(Object.fromEntries(overrides)).toEqual({ a: 'off', b: 'ask' })
  })

  test('收回时有一个没写成 → 其余的照样收回', async () => {
    const { store, overrides, write } = fakeStore({ a: 'off', b: 'off', c_write: null })
    write.mockRejectedValueOnce(timeout())
    await expect(
      replaceTiers(store, async () => {
        for (const name of overrides.keys()) overrides.set(name, 'auto')
        throw timeout()
      })
    ).rejects.toThrow()
    expect(Object.fromEntries(overrides)).toEqual({ a: 'auto', b: 'off', c_write: null })
  })

  test('撤销报错、其实已经写回去了 → 重试时算恢复好了，不说成被别处改过', async () => {
    const { store, overrides, write } = fakeStore({ a: 'off' })
    const { changes } = await replaceTiers(store, async () => void overrides.set('a', null))
    write.mockImplementationOnce(async (name, override) => {
      overrides.set(name, override)
      throw timeout()
    })
    const { failed } = await restoreTiers(store, changes)
    expect(failed).toHaveLength(1)

    expect(await restoreTiers(store, failed)).toMatchObject({ restored: 1, failed: [] })
    expect(write).toHaveBeenCalledTimes(1)
  })

  test('这期间在别处改过的、已经不在清单里的，撤销时跳过', async () => {
    const { store, overrides, write } = fakeStore({ a: 'auto', b: 'auto', c: 'auto' })
    const { changes } = await replaceTiers(store, async () => {
      for (const name of overrides.keys()) overrides.set(name, null)
    })
    overrides.set('a', 'off')
    overrides.delete('b')

    const outcome = await restoreTiers(store, changes)
    expect(outcome.restored).toBe(1)
    expect(write.mock.calls).toEqual([['c', 'auto']])
    expect(overrides.get('a')).toBe('off')
    expect(overrides.has('b')).toBe(false)
  })

  test('先恢复更严格的；放宽的那一个失败时停在严格的一档，并交回来可以再试', async () => {
    const { store, overrides, write } = fakeStore({ loose_write: 'auto', strict: 'off' })
    const { changes } = await replaceTiers(store, async () => {
      for (const name of overrides.keys()) overrides.set(name, null)
    })
    write.mockImplementation(async (name, override) => {
      overrides.set(name, override)
      if (override === 'auto') throw timeout()
    })

    const outcome = await restoreTiers(store, changes)
    expect(write.mock.calls[0]).toEqual(['strict', 'off'])
    expect(outcome.failed.map((c) => c.name)).toEqual(['loose_write'])
    expect(overrides.get('strict')).toBe('off')
    expect(overrides.get('loose_write')).toBeNull()
  })
})
