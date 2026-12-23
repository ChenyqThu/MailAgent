// P2-L13 群聊 @ 资料 —— 群资料引用在请求 body 里的键名：写它的 `libraryRefsBodyPatch` 与读它的
// `readLibraryRefsInput` 必须用同一个。

import { describe, expect, it } from 'vitest'

import {
  libraryRefsBodyPatch,
  readLibraryRefsInput,
  type GroupLibraryRef
} from '../../src/ai-gateway/groupLibraryRefs'

const ref = (fileId: number, path: string): GroupLibraryRef => ({
  fileId,
  path,
  name: path.split('/').pop() ?? path
})

describe('群资料引用 — body 键名单源', () => {
  it('body patch 与校验器共用同一个键名', () => {
    const patch = libraryRefsBodyPatch([ref(2, 'agent-docs/z.md')])
    expect(Object.keys(patch)).toHaveLength(1)
    expect(readLibraryRefsInput(patch).ok).toBe(true)
    expect(libraryRefsBodyPatch([])).toEqual({})
  })
})
