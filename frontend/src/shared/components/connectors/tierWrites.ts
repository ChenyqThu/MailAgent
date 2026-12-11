// 审批档位的写入。共同的规矩：失败时停在更严格的一边 —— 放宽没成功，就不能真的放宽了却告诉
// 用户没改成；撤销只还原用户原来设过的档，别处改过的不碰。

import { inOrder } from '@shared/lib/inOrder'

export type TierName = 'auto' | 'ask' | 'off' | 'deny'

export interface TierState<M extends TierName> {
  /** 用户设过的档，null = 跟随默认。 */
  override: M | null
  /** 服务端折算后的有效档。 */
  effective: M
}

/** 一组档位的读写口。内置工具是一组，每个外部连接各一组。 */
export interface TierStore<M extends TierName> {
  /** 同一组的写入按这个 key 排队。 */
  key: string
  read(): Promise<ReadonlyMap<string, TierState<M>>>
  write(name: string, override: M | null): Promise<unknown>
}

/** 一次批量操作对某个工具的改动。 */
export interface TierChange<M extends TierName> {
  name: string
  before: TierState<M>
  /** 操作之后的覆盖值，撤销前用它判断有没有被别处改过。 */
  after: M | null
}

const STRICTNESS: Record<TierName, number> = { auto: 0, ask: 1, off: 2, deny: 2 }

function isLooser(a: TierName, b: TierName): boolean {
  return STRICTNESS[a] < STRICTNESS[b]
}

/**
 * 放宽权限的写入。请求报错不等于没生效（超时、断线时服务端可能已经存下），所以失败后读一次
 * 真实状态，真的放宽了就收回去，再把原来的错误抛出。
 */
export async function failClosed<T>(
  write: () => Promise<T>,
  retreat: () => Promise<unknown>
): Promise<T> {
  try {
    return await write()
  } catch (err) {
    await retreat().catch(() => undefined)
    throw err
  }
}

async function retreatTo<M extends TierName>(
  store: TierStore<M>,
  targets: ReadonlyMap<string, TierState<M>>
): Promise<void> {
  const now = await store.read()
  for (const [name, before] of targets) {
    const current = now.get(name)
    if (current && isLooser(current.effective, before.effective)) {
      // 一个没收回来，不能把后面的也留在放宽的档上。
      await store.write(name, before.override).catch(() => undefined)
    }
  }
}

/**
 * 改一个工具的档位。失败时收回到哪一档，以写之前服务端的状态为准：界面上显示的可能是前一次
 * 还没落实的改动。
 */
export function writeTier<M extends TierName>(
  store: TierStore<M>,
  name: string,
  next: M | null
): Promise<unknown> {
  return inOrder(store.key, async () => {
    // 最严的一档不存在放宽，不用先读，也不让读取失败拦住它。
    if (next !== null && STRICTNESS[next] === STRICTNESS.off) return store.write(name, next)
    const before = new Map([...(await store.read())].filter(([key]) => key === name))
    return failClosed(
      () => store.write(name, next),
      () => retreatTo(store, before)
    )
  })
}

/**
 * 一次改一批档位（重置、预设、整组设置）。先读一份真实状态当快照，读不到就不执行，免得改完
 * 没法撤销。
 */
export function replaceTiers<M extends TierName, R>(
  store: TierStore<M>,
  run: () => Promise<R>
): Promise<{ result: R; changes: TierChange<M>[] }> {
  return inOrder(store.key, async () => {
    const before = await store.read()
    const result = await failClosed(run, () => retreatTo(store, before))
    // 操作已经成功；这次读取失败只是没有撤销可给。
    const after = await store.read().catch(() => null)
    const changes: TierChange<M>[] = []
    for (const [name, state] of before) {
      const now = after?.get(name)
      if (now && now.override !== state.override) {
        changes.push({ name, before: state, after: now.override })
      }
    }
    return { result, changes }
  })
}

export interface RestoreOutcome<M extends TierName> {
  restored: number
  /** 没写回去的，可以拿来再试一次。 */
  failed: TierChange<M>[]
  error: unknown
}

/** 撤销一批改动。这期间被别处改过、或已经不在清单里的工具跳过。 */
export function restoreTiers<M extends TierName>(
  store: TierStore<M>,
  changes: readonly TierChange<M>[]
): Promise<RestoreOutcome<M>> {
  return inOrder(store.key, async () => {
    const now = await store.read()
    // 先收紧、后放宽：中途断掉时，已经落下的是更严格的那部分。
    const pending = changes
      .filter(({ name, after }) => now.get(name)?.override === after)
      .sort((a, b) => STRICTNESS[b.before.effective] - STRICTNESS[a.before.effective])
    // 上次撤销报错、其实已经写回去的，重试时算恢复好了。
    const already = changes.filter(({ name, before }) => now.get(name)?.override === before.override)
    const outcome: RestoreOutcome<M> = { restored: already.length, failed: [], error: null }
    for (const change of pending) {
      const { name, before } = change
      const current = now.get(name)
      if (current === undefined) continue
      try {
        await failClosed(
          () => store.write(name, before.override),
          () => retreatTo(store, new Map([[name, current]]))
        )
        outcome.restored += 1
      } catch (err) {
        outcome.failed.push(change)
        outcome.error ??= err
      }
    }
    return outcome
  })
}
