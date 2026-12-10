// 附件「打开 / 在文件夹中显示」：先存进「下载」文件夹再交给系统；会执行代码的类型不打开。

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const { rows, root } = vi.hoisted(() => ({
  rows: new Map<number, { local_path: string | null; filename: string }>(),
  root: { current: '' }
}))

vi.mock('node:os', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:os')>()
  return { ...actual, homedir: () => join(root.current, 'home') }
})
vi.mock('electron', () => ({
  ipcMain: { handle: vi.fn() },
  shell: { openPath: vi.fn(), showItemInFolder: vi.fn() }
}))
vi.mock('../../src/electron/main/db', () => ({
  resolveDbPath: () => join(root.current, 'data', 'sync_store.db'),
  getDb: () => ({ prepare: () => ({ get: (id: number) => rows.get(id) }) })
}))

import { openAttachmentInDownloads } from '../../src/electron/main/handlers/attachment'

const shellLike = {
  openPath: vi.fn(async (_path: string) => ''),
  showItemInFolder: vi.fn((_path: string) => {})
}

let nextId = 1
function addAttachment(filename: string, onDisk = true): number {
  const id = nextId++
  const local = join('data', 'attachments', `${id}.bin`)
  if (onDisk) writeFileSync(join(root.current, local), 'x')
  rows.set(id, { local_path: local, filename })
  return id
}
const downloads = (): string => join(root.current, 'home', 'Downloads')
const saved = (): string[] => (existsSync(downloads()) ? readdirSync(downloads()).sort() : [])

beforeEach(() => {
  root.current = mkdtempSync(join(tmpdir(), 'mailagent-att-'))
  mkdirSync(join(root.current, 'data', 'attachments'), { recursive: true })
  rows.clear()
  vi.clearAllMocks()
})
afterEach(() => rmSync(root.current, { recursive: true, force: true }))

describe('openAttachmentInDownloads', () => {
  test('第一次打开会存一份；再打开、再显示都用同一份', async () => {
    const id = addAttachment('plan.docx')
    expect(await openAttachmentInDownloads(id, 'open', shellLike)).toEqual({
      ok: true,
      filename: 'plan.docx',
      newlySaved: true
    })
    const again = await openAttachmentInDownloads(id, 'open', shellLike)
    const shown = await openAttachmentInDownloads(id, 'reveal', shellLike)
    expect([again, shown].map((r) => r.ok && r.newlySaved)).toEqual([false, false])
    expect(saved()).toEqual(['plan.docx'])
    expect(shellLike.openPath).toHaveBeenLastCalledWith(join(downloads(), 'plan.docx'))
    expect(shellLike.showItemInFolder).toHaveBeenCalledWith(join(downloads(), 'plan.docx'))
  })

  test('存过的那份被删了：重新存', async () => {
    const id = addAttachment('a.pdf')
    await openAttachmentInDownloads(id, 'open', shellLike)
    rmSync(join(downloads(), 'a.pdf'))
    expect(await openAttachmentInDownloads(id, 'open', shellLike)).toMatchObject({
      ok: true,
      newlySaved: true
    })
  })

  test('存过的那份被换成指向别处的链接：不跟过去', async () => {
    const id = addAttachment('a.pdf')
    await openAttachmentInDownloads(id, 'open', shellLike)
    const outside = join(root.current, 'secret.pdf')
    writeFileSync(outside, 's')
    rmSync(join(downloads(), 'a.pdf'))
    symlinkSync(outside, join(downloads(), 'a.pdf'))
    await openAttachmentInDownloads(id, 'open', shellLike)
    expect(shellLike.openPath).toHaveBeenLastCalledWith(join(downloads(), 'a_1.pdf'))
  })

  test.each([
    'run.app',
    'x.EXE',
    'x.exe. ',
    'setup.terminal',
    'doc.pdf.command',
    'p.mobileconfig',
    'share.afploc',
    'report.xll',
    'invoice.vhdx'
  ])('%s 不打开，也不存',
    async (filename) => {
      const id = addAttachment(filename)
      expect(await openAttachmentInDownloads(id, 'open', shellLike)).toMatchObject({
        ok: false,
        code: 'E_BLOCKED_TYPE'
      })
      expect(shellLike.openPath).not.toHaveBeenCalled()
      expect(saved()).toEqual([])
    }
  )

  test('被挡的类型仍可在文件夹中显示', async () => {
    const id = addAttachment('setup.dmg')
    expect((await openAttachmentInDownloads(id, 'reveal', shellLike)).ok).toBe(true)
    expect(shellLike.openPath).not.toHaveBeenCalled()
  })

  test('文件名带路径：只会落在「下载」文件夹里', async () => {
    const id = addAttachment('../../evil.pdf')
    expect((await openAttachmentInDownloads(id, 'open', shellLike)).ok).toBe(true)
    expect(saved()).toEqual(['.._.._evil.pdf'])
  })

  test('文件不在磁盘上、附件不存在、系统打不开', async () => {
    const missing = addAttachment('gone.pdf', false)
    expect(await openAttachmentInDownloads(missing, 'open', shellLike)).toMatchObject({
      ok: false,
      code: 'E_NOT_FOUND'
    })
    expect(await openAttachmentInDownloads(9999, 'open', shellLike)).toMatchObject({
      ok: false,
      code: 'E_NOT_FOUND'
    })
    shellLike.openPath.mockResolvedValueOnce('no application')
    expect(await openAttachmentInDownloads(addAttachment('a.xyz'), 'open', shellLike)).toEqual({
      ok: false,
      code: 'E_INTERNAL',
      message: 'no application'
    })
  })
})
