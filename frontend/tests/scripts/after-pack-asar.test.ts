import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

const afterPack = createRequire(import.meta.url)('../../scripts/afterPack.cjs') as {
  default: (context: unknown) => Promise<void>
  unexpectedAsarEntries: (asarPath: string) => string[]
}

let dir: string
// Electron 的 fs 会把 .asar 当目录；打包走普通 Node，这里关掉才和打包时一致。
const electronProcess = process as NodeJS.Process & { noAsar?: boolean }
const noAsar = electronProcess.noAsar

beforeEach(() => {
  electronProcess.noAsar = true
  dir = mkdtempSync(join(tmpdir(), 'after-pack-'))
})

afterEach(() => {
  rmSync(dir, { recursive: true, force: true })
  electronProcess.noAsar = noAsar
})

function writeAsar(names: string[]): string {
  const files = Object.fromEntries(names.map((name) => [name, { size: 0, offset: '0' }]))
  const json = Buffer.from(JSON.stringify({ files }))
  const prefix = Buffer.alloc(16)
  prefix.writeUInt32LE(4, 0)
  prefix.writeUInt32LE(json.length + 8, 4)
  prefix.writeUInt32LE(json.length + 4, 8)
  prefix.writeUInt32LE(json.length, 12)
  const path = join(dir, 'app.asar')
  writeFileSync(path, Buffer.concat([prefix, json]))
  return path
}

describe('afterPack 的 app.asar 内容校验', () => {
  it('只有编译产物和依赖时放行', () => {
    expect(
      afterPack.unexpectedAsarEntries(writeAsar(['node_modules', 'out', 'package.json']))
    ).toEqual([])
  })

  it('列出混进来的本地文件', () => {
    const path = writeAsar(['node_modules', 'out', 'package.json', 'ai_chat.db', '.omc'])
    expect(afterPack.unexpectedAsarEntries(path)).toEqual(['ai_chat.db', '.omc'])
  })

  it.each(['darwin', 'win32'])('%s 打包时混入本地文件就失败', async (platform) => {
    const asar = writeAsar(['out', 'package.json', 'ai_chat.db'])
    const resources =
      platform === 'darwin'
        ? join(dir, 'MailAgent.app', 'Contents', 'Resources')
        : join(dir, 'resources')
    mkdirSync(resources, { recursive: true })
    renameSync(asar, join(resources, 'app.asar'))
    await expect(
      afterPack.default({
        electronPlatformName: platform,
        appOutDir: dir,
        packager: { appInfo: { productFilename: 'MailAgent' } }
      })
    ).rejects.toThrow('ai_chat.db')
  })
})
