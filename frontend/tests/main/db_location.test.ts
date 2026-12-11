// 数据库位置：主进程实际打开的文件，必须和传给后台的 SYNC_STORE_DB_PATH 是同一个。
// 全部用临时目录，不碰真实的用户数据。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync
} from 'fs'
import { tmpdir } from 'os'
import { join, relative } from 'path'

const state = vi.hoisted(() => ({
  userData: '',
  packaged: true,
  ready: true,
  showMessageBox: vi.fn()
}))

vi.mock('electron', () => ({
  app: {
    getPath: () => {
      if (!state.ready) throw new Error('not ready')
      return state.userData
    },
    get isPackaged() {
      return state.packaged
    }
  },
  dialog: { showOpenDialog: vi.fn(), showMessageBox: state.showMessageBox },
  ipcMain: { handle: vi.fn() }
}))

const ENV_KEYS = ['SYNC_STORE_DB_PATH', 'MAILAGENT_DATA_ROOT'] as const
const savedEnv = new Map<string, string | undefined>()

let defaultPath = ''
let customPath = ''

/** 模拟重新打开 App：模块状态清空，配置文件和磁盘保持原样。 */
async function launch() {
  vi.resetModules()
  const db = await import('../../src/electron/main/db')
  const settings = await import('../../src/electron/main/handlers/settings')
  const notice = await import('../../src/electron/main/db_location_notice')
  const { BackendLifecycleManager } = await import('../../src/electron/main/backend_lifecycle')
  return {
    ...db,
    ...notice,
    updateSettingsPatch: settings.updateSettingsPatch,
    backendDbPath: () => {
      const manager = new BackendLifecycleManager()
      const build = (
        manager as unknown as { buildBaseEnv(root: string): NodeJS.ProcessEnv }
      ).buildBaseEnv.bind(manager)
      return build(db.resolveDataRoot()).SYNC_STORE_DB_PATH
    }
  }
}

function configure(dbPath: string | null): void {
  writeFileSync(join(state.userData, 'settings.json'), JSON.stringify({ dbPath }), 'utf8')
}

function configured(): unknown {
  return JSON.parse(readFileSync(join(state.userData, 'settings.json'), 'utf8')).dbPath
}

function createFile(path: string): void {
  mkdirSync(join(path, '..'), { recursive: true })
  writeFileSync(path, 'db')
}

beforeEach(() => {
  for (const key of ENV_KEYS) {
    savedEnv.set(key, process.env[key])
    delete process.env[key]
  }
  state.userData = mkdtempSync(join(tmpdir(), 'mailagent-db-location-'))
  state.packaged = true
  state.ready = true
  state.showMessageBox.mockReset()
  defaultPath = join(state.userData, 'data', 'sync_store.db')
  customPath = join(state.userData, 'elsewhere', 'mail.db')
})

afterEach(() => {
  for (const key of ENV_KEYS) {
    const value = savedEnv.get(key)
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  rmSync(state.userData, { recursive: true, force: true })
})

describe('前端和后台使用同一个数据库文件', () => {
  test('没有自定义：用默认位置', async () => {
    const app = await launch()
    expect(app.resolveDbPath()).toBe(defaultPath)
    expect(app.backendDbPath()).toBe(defaultPath)
    expect(app.describeDbLocation()).toMatchObject({
      path: defaultPath,
      source: 'default',
      nextPath: defaultPath,
      override: null
    })
  })

  test('自定义指向有效文件：用自定义位置', async () => {
    createFile(customPath)
    configure(customPath)
    const app = await launch()
    expect(app.resolveDbPath()).toBe(customPath)
    expect(app.backendDbPath()).toBe(customPath)
    expect(app.describeDbLocation()).toMatchObject({
      path: customPath,
      source: 'settings',
      exists: true,
      override: { path: customPath, problem: null }
    })
  })

  test('自定义指向文件夹：回到默认位置并说明原因', async () => {
    createFile(defaultPath)
    const folder = join(state.userData, 'picked')
    mkdirSync(folder)
    configure(folder)
    const app = await launch()
    expect(app.resolveDbPath()).toBe(defaultPath)
    expect(app.backendDbPath()).toBe(defaultPath)
    expect(app.describeDbLocation()).toMatchObject({
      path: defaultPath,
      source: 'default',
      nextPath: defaultPath,
      override: { path: folder, problem: 'folder' }
    })
    expect(readdirSync(folder)).toEqual([])
  })

  test('自定义指向不存在的路径：回到默认位置并说明原因，不新建文件', async () => {
    configure(customPath)
    const app = await launch()
    expect(app.resolveDbPath()).toBe(defaultPath)
    expect(app.backendDbPath()).toBe(defaultPath)
    expect(app.describeDbLocation()).toMatchObject({
      exists: false,
      defaultExists: false,
      override: { path: customPath, problem: 'missing' }
    })
    expect(existsSync(customPath)).toBe(false)
    expect(existsSync(defaultPath)).toBe(false)
  })

  test('恢复默认：重新打开后才换，期间重启后台也不换', async () => {
    createFile(defaultPath)
    createFile(customPath)
    configure(customPath)
    const app = await launch()
    expect(app.resolveDbPath()).toBe(customPath)
    app.updateSettingsPatch({ dbPath: null })
    expect(app.resolveDbPath()).toBe(customPath)
    expect(app.backendDbPath()).toBe(customPath)
    expect(app.describeDbLocation()).toMatchObject({
      path: customPath,
      source: 'settings',
      nextPath: defaultPath,
      override: null
    })

    const next = await launch()
    expect(next.resolveDbPath()).toBe(defaultPath)
    expect(next.backendDbPath()).toBe(defaultPath)
    expect(readFileSync(customPath, 'utf8')).toBe('db')
  })

  test('撤销恢复：回到自定义位置，重新打开后不变', async () => {
    createFile(customPath)
    configure(customPath)
    const app = await launch()
    app.resolveDbPath()
    app.updateSettingsPatch({ dbPath: null })
    expect(app.updateSettingsPatch({ dbPath: customPath }).dbPath).toBe(customPath)
    expect(app.describeDbLocation()).toMatchObject({ path: customPath, nextPath: customPath })

    const next = await launch()
    expect(next.resolveDbPath()).toBe(customPath)
    expect(next.backendDbPath()).toBe(customPath)
  })

  test('运行中自定义路径重新出现：仍用这次启动选定的文件', async () => {
    createFile(defaultPath)
    configure(customPath)
    const app = await launch()
    expect(app.resolveDbPath()).toBe(defaultPath)
    createFile(customPath)
    expect(app.resolveDbPath()).toBe(defaultPath)
    expect(app.backendDbPath()).toBe(defaultPath)
    expect(app.describeDbLocation().nextPath).toBe(customPath)
  })

  test('App 还没就绪时读不到设置，不会把默认位置记死', async () => {
    createFile(customPath)
    configure(customPath)
    const app = await launch()
    state.ready = false
    app.resolveDbPath()
    state.ready = true
    expect(app.resolveDbPath()).toBe(customPath)
  })

  test('环境变量指向文件时优先，并转成绝对路径交给后台', async () => {
    const envPath = join(state.userData, 'env', 'mail.db')
    createFile(envPath)
    process.env.SYNC_STORE_DB_PATH = relative(process.cwd(), envPath)
    const app = await launch()
    expect(app.resolveDbPath()).toBe(envPath)
    expect(app.backendDbPath()).toBe(envPath)
    expect(app.describeDbLocation().source).toBe('env')
  })

  test('环境变量指向文件夹时忽略', async () => {
    process.env.SYNC_STORE_DB_PATH = state.userData
    const app = await launch()
    expect(app.resolveDbPath()).toBe(defaultPath)
    expect(app.backendDbPath()).toBe(defaultPath)
  })
})

describe('保存设置', () => {
  test('拒绝把文件夹存成数据库位置', async () => {
    createFile(customPath)
    configure(customPath)
    const app = await launch()
    expect(app.updateSettingsPatch({ dbPath: state.userData }).dbPath).toBe(customPath)
    expect(configured()).toBe(customPath)
  })
})

describe('启动时说明数据库位置', () => {
  test('位置正常时不打扰', async () => {
    createFile(customPath)
    configure(customPath)
    const app = await launch()
    expect(await app.confirmEmptyDbStart()).toBe(true)
    await app.explainDbFallback()
    expect(state.showMessageBox).not.toHaveBeenCalled()
  })

  test('全新安装没有数据库时走原来的流程', async () => {
    const app = await launch()
    expect(await app.confirmEmptyDbStart()).toBe(true)
    expect(state.showMessageBox).not.toHaveBeenCalled()
  })

  test.each([
    ['退出', 0, false],
    ['重新开始', 1, true]
  ])('自定义无效且默认位置也没有库：先问，选「%s」', async (_label, response, goOn) => {
    configure(customPath)
    state.showMessageBox.mockResolvedValue({ response })
    const app = await launch()
    expect(await app.confirmEmptyDbStart()).toBe(goOn)
    expect(state.showMessageBox).toHaveBeenCalledTimes(1)
    expect(state.showMessageBox.mock.calls[0][0]).toMatchObject({ defaultId: 0, cancelId: 0 })
    expect(existsSync(defaultPath)).toBe(false)
  })

  test('指向文件夹时不提外接硬盘：接上硬盘也用不了', async () => {
    const folder = join(state.userData, 'picked')
    mkdirSync(folder)
    configure(folder)
    state.showMessageBox.mockResolvedValue({ response: 0 })
    const app = await launch()
    await app.confirmEmptyDbStart()
    createFile(defaultPath)
    await app.explainDbFallback()
    expect(state.showMessageBox).toHaveBeenCalledTimes(2)
    for (const [options] of state.showMessageBox.mock.calls) {
      expect(options.detail).toContain('是一个文件夹')
      expect(options.detail).not.toContain('硬盘')
    }
  })

  test('自定义无效但默认位置有库：说明，选「恢复默认位置」才清掉设置', async () => {
    createFile(defaultPath)
    configure(customPath)
    state.showMessageBox.mockResolvedValueOnce({ response: 0 })
    const app = await launch()
    expect(await app.confirmEmptyDbStart()).toBe(true)
    expect(state.showMessageBox).not.toHaveBeenCalled()
    await app.explainDbFallback()
    expect(state.showMessageBox).toHaveBeenCalledTimes(1)
    expect(configured()).toBe(customPath)

    state.showMessageBox.mockResolvedValueOnce({ response: 1 })
    await app.explainDbFallback()
    expect(configured()).toBeNull()
  })
})
