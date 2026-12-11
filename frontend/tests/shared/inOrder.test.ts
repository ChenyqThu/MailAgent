import { expect, test } from 'vitest'

import { inOrder } from '@shared/lib/inOrder'

test('空闲时同步发起；同一个 key 排队，前一个失败也照常轮到后一个；不同 key 互不等待', async () => {
  const log: string[] = []
  let failFirst = (): void => {}
  const first = inOrder('a', () => {
    log.push('a1')
    return new Promise<void>((_, reject) => (failFirst = () => reject(new Error('boom'))))
  })
  expect(log).toEqual(['a1'])
  const second = inOrder('a', async () => void log.push('a2'))
  const other = inOrder('b', async () => void log.push('b1'))
  await other
  expect(log).toEqual(['a1', 'b1'])
  failFirst()
  await expect(first).rejects.toThrow('boom')
  await second
  expect(log).toEqual(['a1', 'b1', 'a2'])
})
