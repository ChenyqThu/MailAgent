// @vitest-environment happy-dom
//
// 引导各步如实说明状态：哪里没做完、失败了怎么办、前面的选择带来什么结果。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'

const ipcMock = vi.hoisted(() => ({
  checkEnv: vi.fn(),
  openPrivacyPane: vi.fn(),
  syncProgress: vi.fn(),
  bootBackend: vi.fn(),
  enterApp: vi.fn(),
  discoverFolders: vi.fn(),
  setFolderWhitelist: vi.fn(),
  finalize: vi.fn(),
  llmProviderSave: vi.fn(),
  llmProviderTest: vi.fn(),
  legacyInherit: vi.fn(),
  legacyMigrate: vi.fn(),
  legacyVerify: vi.fn()
}))
vi.mock('../../src/electron/renderer/onboarding/ipc', () => ipcMock)
const platform = vi.hoisted(() => ({ value: 'darwin' }))
vi.mock('@shared/ipc/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@shared/ipc/client')>()),
  getElectronPlatform: () => platform.value
}))

import { LegacyFlow } from '../../src/electron/renderer/onboarding/branches'
import {
  StepAiModel,
  StepBackend,
  StepDone,
  StepFDA,
  StepFolders,
  StepPlugins,
  StepSync,
  StepWelcome
} from '../../src/electron/renderer/onboarding/steps'

const noop = (): void => {}
const flush = (): Promise<void> => act(async () => {})
const tick = (ms: number): Promise<void> =>
  act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
const button = (name: RegExp | string): HTMLButtonElement =>
  screen.getByRole('button', { name }) as HTMLButtonElement
const click = (name: RegExp | string): Promise<void> =>
  act(async () => void fireEvent.click(button(name)))
const submit = (): HTMLButtonElement =>
  document.querySelector('button[type="submit"]') as HTMLButtonElement

const progress = (over: object = {}): object => ({
  exists: false,
  total: 0,
  byStatus: {},
  synced: 0,
  dbVersion: null,
  ready: false,
  ...over
})
const READY = { exists: true, dbVersion: 90, ready: true }

beforeEach(() => {
  vi.resetAllMocks()
  platform.value = 'darwin'
  ipcMock.enterApp.mockResolvedValue({ ok: true })
  ipcMock.openPrivacyPane.mockResolvedValue({ ok: true })
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

describe('StepBackend 的确认', () => {
  const renderBackend = (onNext = vi.fn()): typeof onNext => {
    function Harness(): React.JSX.Element {
      const [ack, setAck] = useState(false)
      return (
        <StepBackend
          backend="davmail"
          setBackend={noop}
          davAck={ack}
          setDavAck={setAck}
          comAck={false}
          setComAck={noop}
          onNext={onNext}
          onBack={noop}
          eyebrow="第 2 步 · 选择邮件源"
        />
      )
    }
    render(<Harness />)
    return onNext
  }

  test('重新回到这一步时说明保持展开；没确认时说明原因，确认后才能继续', async () => {
    const onNext = renderBackend()
    const ack = screen.getByRole('checkbox', { name: /我已了解/ })
    expect(screen.getByText('勾选上方的确认后才能继续')).toBeTruthy()
    await act(async () => void fireEvent.click(submit()))
    expect(onNext).not.toHaveBeenCalled()
    expect(document.activeElement).toBe(ack)

    await act(async () => void fireEvent.click(ack))
    expect(screen.queryByText('勾选上方的确认后才能继续')).toBeNull()
    await act(async () => void fireEvent.click(submit()))
    expect(onNext).toHaveBeenCalledTimes(1)
  })

  test('收起说明后点下一步，会重新展开并把焦点移到确认', async () => {
    renderBackend()
    await click('收起说明')
    expect(screen.queryByRole('checkbox')).toBeNull()
    await act(async () => void fireEvent.click(submit()))
    expect(document.activeElement).toBe(screen.getByRole('checkbox', { name: /我已了解/ }))
  })
})

describe('StepFDA', () => {
  const env = (over: object = {}): object => ({
    os: 'pass',
    pythonRuntime: 'pass',
    dataWritable: 'pass',
    fda: 'pass',
    automation: 'warn',
    ...over
  })
  const renderFda = (
    backend: 'applescript' | 'davmail' | 'outlook_com' = 'applescript'
  ): { onNext: () => void; setFdaSkipped: () => void } => {
    const props = { onNext: vi.fn(), setFdaSkipped: vi.fn() }
    render(
      <StepFDA {...props} backend={backend} onBack={noop} eyebrow="第 3 步 · 环境与权限" />
    )
    return props
  }
  const rowLabels = (): string[] =>
    Array.from(document.querySelectorAll('.chk-row')).map(
      (row) => row.querySelector('.text-\\[14px\\]')?.firstChild?.textContent ?? ''
    )

  test('按所选邮件源检查：用 Mail.app 收信才查完全磁盘访问和自动化', async () => {
    ipcMock.checkEnv.mockResolvedValue(env())
    renderFda('applescript')
    await flush()
    expect(ipcMock.checkEnv).toHaveBeenCalledWith('applescript')
    expect(rowLabels()).toEqual([
      'macOS 版本',
      '运行组件',
      '数据文件夹可写入',
      '完全磁盘访问',
      '自动化 · 控制 Mail.app'
    ])
  })

  test('Mac 上用 DavMail 收信：不要求完全磁盘访问，主按钮是「下一步」', async () => {
    ipcMock.checkEnv.mockResolvedValue({ os: 'pass', pythonRuntime: 'pass', dataWritable: 'pass' })
    const p = renderFda('davmail')
    await flush()
    expect(rowLabels()).toEqual(['macOS 版本', '运行组件', '数据文件夹可写入'])
    expect(document.body.textContent).not.toMatch(/完全磁盘访问|Mail\.app/)
    expect(submit().textContent).toContain('下一步')
    expect(submit().disabled).toBe(false)
    expect(screen.getByText('环境检查通过，可以继续。')).toBeTruthy()
    await act(async () => void fireEvent.click(submit()))
    expect(p.setFdaSkipped).toHaveBeenLastCalledWith(false)
  })

  test('Windows：查 Windows 版本，不列 Mail.app 的权限；用 Outlook 收信时查经典版 Outlook', async () => {
    platform.value = 'win32'
    ipcMock.checkEnv.mockResolvedValue({
      os: 'pass',
      pythonRuntime: 'pass',
      dataWritable: 'pass',
      outlook: 'pass'
    })
    renderFda('outlook_com')
    await flush()
    expect(rowLabels()).toEqual(['Windows 版本', '运行组件', '数据文件夹可写入', '经典版 Outlook'])
    expect(document.body.textContent).not.toMatch(/macOS|完全磁盘访问|Mail\.app|系统环境检查没有通过/)
    expect(submit().disabled).toBe(false)
    expect(submit().textContent).toContain('下一步')
  })

  test('Windows 上没找到经典版 Outlook：说明怎么办，但不挡住继续', async () => {
    platform.value = 'win32'
    ipcMock.checkEnv.mockResolvedValue({
      os: 'pass',
      pythonRuntime: 'pass',
      dataWritable: 'pass',
      outlook: 'fail'
    })
    const p = renderFda('outlook_com')
    await flush()
    expect(screen.getByText('没有找到经典版 Outlook')).toBeTruthy()
    expect(submit().disabled).toBe(false)
    await act(async () => void fireEvent.click(submit()))
    expect(p.onNext).toHaveBeenCalledTimes(1)
  })

  test('8 秒没有结果时写明是超时，不把各项标成有问题；迟到的结果照常采用', async () => {
    vi.useFakeTimers()
    let resolve!: (v: object) => void
    ipcMock.checkEnv.mockReturnValue(new Promise((r) => (resolve = r)))
    renderFda()
    await tick(8000)
    expect(screen.getByText(/检测超时：8 秒内没有完成环境检测/)).toBeTruthy()
    expect(screen.getAllByText('未完成检测')).toHaveLength(5)
    expect(screen.queryByText('还没有「完全磁盘访问」权限')).toBeNull()
    await act(async () => resolve(env()))
    expect(screen.queryByText('未完成检测')).toBeNull()
  })

  test('重新检测之后，上一次检测的结果不再覆盖新的', async () => {
    vi.useFakeTimers()
    let first!: (v: object) => void
    ipcMock.checkEnv
      .mockReturnValueOnce(new Promise((r) => (first = r)))
      .mockResolvedValueOnce(env())
    renderFda()
    await tick(8000)
    await click(/重新检测/)
    await act(async () => first(env({ os: 'fail' })))
    expect(screen.queryByText(/系统环境检查没有通过/)).toBeNull()
  })

  test('检测调用报错时不说成超时', async () => {
    ipcMock.checkEnv.mockRejectedValue(new Error('x'))
    renderFda()
    await flush()
    expect(screen.getByText(/没能完成环境检测/)).toBeTruthy()
    expect(screen.queryByText(/检测超时/)).toBeNull()
  })

  test.each(['fail', 'warn'])('完全磁盘访问为 %s 时给出入口，底部只有一个出口', async (fda) => {
    ipcMock.checkEnv.mockResolvedValue(env({ fda }))
    const p = renderFda()
    await flush()
    await click(/打开系统设置/)
    expect(ipcMock.openPrivacyPane).toHaveBeenCalledWith('AllFiles')
    expect(screen.queryByText('稍后设置')).toBeNull()
    expect(submit().textContent).toContain('先跳过，稍后授权')
    await act(async () => void fireEvent.click(submit()))
    expect(p.setFdaSkipped).toHaveBeenLastCalledWith(true)
    expect(p.onNext).toHaveBeenCalledTimes(1)
  })

  test('已经授权时继续，会清掉之前的跳过记录', async () => {
    ipcMock.checkEnv.mockResolvedValue(env())
    const p = renderFda()
    await flush()
    await act(async () => void fireEvent.click(submit()))
    expect(p.setFdaSkipped).toHaveBeenLastCalledWith(false)
  })

  test('系统检查没通过时保留「跳过并继续」', async () => {
    ipcMock.checkEnv.mockResolvedValue(env({ dataWritable: 'fail', fda: 'fail' }))
    const p = renderFda()
    await flush()
    expect(submit().disabled).toBe(true)
    await click('跳过并继续')
    expect(p.onNext).toHaveBeenCalledTimes(1)
  })
})

describe('StepSync', () => {
  const renderSync = (notionConnected = true): void =>
    void render(
      <StepSync
        onNext={noop}
        onBack={noop}
        setBackground={noop}
        notionConnected={notionConnected}
        eyebrow="第 5 步 · 首次同步"
      />
    )

  test('60 秒没有任何进度才提示；重试启动留在向导里，失败写原因', async () => {
    vi.useFakeTimers()
    ipcMock.syncProgress.mockResolvedValue(progress())
    ipcMock.bootBackend.mockResolvedValue({ ok: false, error: { code: 'X', message: '没起来' } })
    renderSync()
    await tick(55_000)
    expect(screen.queryByText(/还没收到同步进度/)).toBeNull()
    await tick(8_000)
    expect(screen.getByText(/还没收到同步进度/)).toBeTruthy()
    await click('重试启动')
    expect(ipcMock.bootBackend).toHaveBeenCalledWith({ stay: true })
    expect(screen.getByText(/没起来/)).toBeTruthy()
    await click('先进入主窗口')
    expect(ipcMock.enterApp).toHaveBeenCalledTimes(1)
  })

  test('进度查询一直不返回时同样提示', async () => {
    vi.useFakeTimers()
    ipcMock.syncProgress.mockReturnValue(new Promise(noop))
    renderSync()
    await tick(63_000)
    expect(screen.getByText(/还没收到同步进度/)).toBeTruthy()
  })

  test('还有进展就不提示，恢复后提示消失', async () => {
    vi.useFakeTimers()
    let n = 0
    ipcMock.syncProgress.mockImplementation(async () =>
      progress({ exists: true, dbVersion: 90, total: 100, synced: n })
    )
    renderSync()
    for (let i = 0; i < 3; i++) {
      await tick(30_000)
      n += 1
    }
    expect(screen.queryByText(/还没收到同步进度/)).toBeNull()
    await tick(70_000)
    expect(screen.getByText(/还没收到同步进度/)).toBeTruthy()
    n += 1
    await tick(3_000)
    expect(screen.queryByText(/还没收到同步进度/)).toBeNull()
  })

  test('重试启动成功后提示消失，焦点回到标题', async () => {
    vi.useFakeTimers()
    ipcMock.syncProgress.mockResolvedValue(progress())
    ipcMock.bootBackend.mockResolvedValue({ ok: true, ready: false })
    renderSync()
    await tick(63_000)
    button('重试启动').focus()
    await click('重试启动')
    expect(screen.queryByText(/还没收到同步进度/)).toBeNull()
    expect(document.activeElement).toBe(screen.getByRole('heading', { level: 1 }))
  })

  test('数据库就绪不说成同步完成；进度按真实数字显示', async () => {
    ipcMock.syncProgress.mockResolvedValue(progress({ ...READY, total: 200, synced: 50 }))
    renderSync()
    await flush()
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('本地数据库已就绪')
    expect(document.body.textContent).not.toMatch(/首次同步完成|sync_state|db_version/)
    expect(screen.getByText('25%')).toBeTruthy()
    expect(submit().disabled).toBe(false)
  })

  test('没连 Notion 时不提写入 Notion', async () => {
    ipcMock.syncProgress.mockResolvedValue(progress(READY))
    renderSync(false)
    await flush()
    expect(document.body.textContent).not.toContain('Notion')
    expect(screen.getByText(/只保存在这台电脑上/)).toBeTruthy()
  })
})

describe('StepFolders', () => {
  const folder = {
    imap_name: 'Projects',
    display_name: 'Projects',
    is_system: false,
    is_synced: false,
    children: []
  }
  const renderFolders = (): (() => void) => {
    const onNext = vi.fn()
    render(<StepFolders onNext={onNext} onBack={noop} eyebrow="第 5 步 · 选择文件夹" />)
    return onNext
  }

  test('保存失败时不前进，可以重试或跳过', async () => {
    ipcMock.discoverFolders.mockResolvedValue({ folders: [folder], tree: [folder], whitelist: [] })
    ipcMock.setFolderWhitelist.mockRejectedValueOnce(new Error('x')).mockResolvedValueOnce({})
    const onNext = renderFolders()
    await flush()
    await act(async () => void fireEvent.click(screen.getByRole('checkbox', { name: 'Projects' })))
    await click(/继续/)
    expect(onNext).not.toHaveBeenCalled()
    expect(screen.getByText(/没能保存你选的文件夹/)).toBeTruthy()
    expect(button('先跳过，稍后再选')).toBeTruthy()
    await click('重试保存')
    expect(ipcMock.setFolderWhitelist).toHaveBeenLastCalledWith(['Projects'])
    expect(onNext).toHaveBeenCalledTimes(1)
  })

  test('列表没拿到时可以重新获取', async () => {
    ipcMock.discoverFolders
      .mockRejectedValueOnce(new Error('x'))
      .mockResolvedValueOnce({ folders: [folder], tree: [folder], whitelist: [] })
    renderFolders()
    await flush()
    await click('重新获取列表')
    expect(screen.getByRole('checkbox', { name: 'Projects' })).toBeTruthy()
  })

  test('列表没拿到时点「继续」不写空名单', async () => {
    ipcMock.discoverFolders.mockRejectedValue(new Error('x'))
    const onNext = renderFolders()
    await flush()
    await click(/^继续/)
    expect(ipcMock.setFolderWhitelist).not.toHaveBeenCalled()
    expect(onNext).toHaveBeenCalledTimes(1)
  })
})

describe('StepPlugins', () => {
  const renderPlugins = (over: object = {}): void =>
    void render(
      <StepPlugins
        plugins={{ llm: true }}
        setPlugins={noop}
        backend="applescript"
        notionConnected={false}
        aiConfigured={false}
        onNext={noop}
        onBack={noop}
        eyebrow="第 6 步 · 插件"
        {...over}
      />
    )

  test('没连 Notion 时不显示成已开启', () => {
    renderPlugins()
    expect(screen.getByText(/还没有连接 Notion/)).toBeTruthy()
    expect(screen.getByRole('switch', { name: 'Notion 同步' }).getAttribute('aria-checked')).toBe(
      'false'
    )
  })

  test('AI 模型已保存时不再标「未配置」', () => {
    renderPlugins({ aiConfigured: true })
    expect(screen.queryByText('未配置')).toBeNull()
  })
})

describe('StepAiModel', () => {
  const type = (v: string): void =>
    void fireEvent.change(screen.getByLabelText(/API 密钥/), { target: { value: v } })

  test('保存并测试之后，跳过旁边说明配置会保留', async () => {
    ipcMock.llmProviderSave.mockResolvedValue({ ok: true })
    ipcMock.llmProviderTest.mockResolvedValue({ ok: false, error: '401' })
    const onSaved = vi.fn()
    function Harness(): React.JSX.Element {
      const [saved, setSaved] = useState(false)
      return (
        <StepAiModel
          saved={saved}
          onSaved={() => {
            onSaved()
            setSaved(true)
          }}
          onNext={noop}
          onBack={noop}
          eyebrow="第 6 步 · AI 模型"
        />
      )
    }
    render(<Harness />)
    expect(screen.queryByText(/刚才保存的模型配置会保留/)).toBeNull()
    type('test-key')
    await click('保存并测试连接')
    expect(onSaved).toHaveBeenCalledTimes(1)
    expect(screen.getByText(/刚才保存的模型配置会保留/)).toBeTruthy()
  })
})

describe('StepDone', () => {
  const renderDone = (over: object = {}): void =>
    void render(
      <StepDone
        plugins={{ calendar: true }}
        backend="davmail"
        notionConnected={false}
        aiConfigured
        fdaSkipped={false}
        background={false}
        onLaunched={noop}
        eyebrow="第 8 步 · 完成"
        {...over}
      />
    )
  const title = (): string | null => screen.getByRole('heading', { level: 1 }).textContent

  test('成功之前不说设置完成；失败时标题是启动失败', async () => {
    ipcMock.finalize
      .mockResolvedValueOnce({ ok: false, error: { code: 'X', message: '写不进去' } })
      .mockResolvedValueOnce({ ok: true })
    renderDone()
    expect(title()).toBe('最后一步：启动 MailAgent')
    expect(document.body.textContent).not.toContain('onboarding_done')
    await click(/进入主窗口/)
    expect(title()).toBe('启动失败')
    expect(screen.getByText('写不进去')).toBeTruthy()
    expect(document.body.textContent).not.toContain('设置完成')
    await click(/重试/)
    expect(title()).toBe('设置完成')
  })

  test('列出本次选择', () => {
    renderDone()
    const rows = Array.from(document.querySelectorAll('dl > div')).map((r) => r.textContent)
    expect(rows).toEqual([
      '邮件源DavMail',
      'Notion未连接，邮件只保存在本机',
      'AI 模型已保存',
      '已开启的功能日历同步'
    ])
  })
})

describe('StepWelcome', () => {
  test('已有配置只缺一项时说明缺什么', () => {
    render(
      <StepWelcome
        onNext={noop}
        onLegacy={noop}
        legacyFound={false}
        missing={['USER_EMAIL']}
        eyebrow="第 1 步 · 欢迎"
      />
    )
    expect(screen.getByText(/用户邮箱/)).toBeTruthy()
    expect(document.body.textContent).not.toContain('USER_EMAIL')
  })
})

describe('LegacyFlow', () => {
  test('旧版设置不全、要先按新用户填写时，能返回', async () => {
    ipcMock.legacyInherit.mockResolvedValue({
      ok: false,
      error: { code: 'E_MISSING_CONFIG', message: '旧版设置里没有用户邮箱。' }
    })
    const onBack = vi.fn()
    render(
      <LegacyFlow
        detect={{ found: true, dbVersion: 10, emailCount: 3 }}
        onComplete={noop}
        onRollback={noop}
        onBack={onBack}
      />
    )
    await click(/安全复制并迁移/)
    expect(screen.getByText('旧版设置里没有用户邮箱。')).toBeTruthy()
    await click(/返回/)
    expect(onBack).toHaveBeenCalledTimes(1)
  })

  test('补全任务是只读清单；校验项和说明不出现内部名词', async () => {
    ipcMock.legacyInherit.mockResolvedValue({ ok: true })
    ipcMock.legacyMigrate.mockResolvedValue({ ok: true, dbVersionBefore: 10, dbVersionAfter: 90 })
    ipcMock.legacyVerify.mockResolvedValue({
      verified: true,
      checks: [{ key: 'email_rows', label: '能读到历史邮件', pass: true }]
    })
    render(
      <LegacyFlow
        detect={{ found: true, dbVersion: 10, emailCount: 3 }}
        onComplete={noop}
        onRollback={noop}
        onBack={noop}
      />
    )
    const jargon = /Schema|db_version|v17|0\.1\.0|PM2|writer|SSoT|NOTION_READ|CREATE INDEX|幂等/
    expect(document.body.textContent).not.toMatch(jargon)
    expect(screen.queryByRole('button', { name: '直接使用旧文件夹' })).toBeNull()
    await click(/安全复制并迁移/)
    expect(document.body.textContent).not.toMatch(jargon)
    await click(/查看补全建议/)
    expect(screen.getAllByRole('listitem')).toHaveLength(3)
    expect(document.querySelector('[aria-pressed]')).toBeNull()
    expect(document.body.textContent).not.toMatch(jargon)
    expect(screen.getByText(/不会自动运行/)).toBeTruthy()
    // 清单只是说明，没有可跳过的操作：只留一个进入主窗口的按钮。
    expect(screen.queryByRole('button', { name: '跳过' })).toBeNull()
    expect(
      Array.from(document.querySelectorAll('.wiz-footer button')).map((b) => b.textContent?.trim())
    ).toEqual(['进入主窗口'])
  })

  test('补全任务给出能复制的命令；没有命令的那项如实说明', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } })
    ipcMock.legacyInherit.mockResolvedValue({ ok: true })
    ipcMock.legacyMigrate.mockResolvedValue({ ok: true, dbVersionBefore: 10, dbVersionAfter: 90 })
    ipcMock.legacyVerify.mockResolvedValue({
      verified: true,
      checks: [{ key: 'email_rows', label: '能读到历史邮件', pass: true }]
    })
    render(
      <LegacyFlow
        detect={{ found: true, dbVersion: 10, emailCount: 3 }}
        onComplete={noop}
        onRollback={noop}
        onBack={noop}
      />
    )
    await click(/安全复制并迁移/)
    await click(/查看补全建议/)
    expect(screen.getByText('mailagent backfill body --all')).toBeTruthy()
    expect(screen.getByText('mailagent backfill metadata --all')).toBeTruthy()
    expect(screen.getByText(/还没有现成的命令/)).toBeTruthy()
    await click(/复制补全邮件正文和附件的命令/)
    expect(writeText).toHaveBeenCalledWith('mailagent backfill body --all')
    expect(screen.getByText(/在终端里运行/)).toBeTruthy()
  })
})
