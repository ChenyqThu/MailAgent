// @vitest-environment happy-dom
//
// 挂载根的树内操作（task 09-03 P2-L6；design §8.2，mockup A3 / D1）。四组判据，每条错了在真 app 里
// 都是「摘不掉的根」「删了用户的文件」或「界面上漏出绝对路径」：
//   · 卸载 = `DELETE /library/mounts/{id}` 一条，**不碰任何文件端点**（F5：不删行、不动磁盘），
//     确认文案说的是「磁盘上的文件一个都不动」，不是作废的旧口径「只删索引」；
//   · 切只读 = `PATCH {mode:'ro'}` 直接发，**不因为有文件在编辑而拒绝**（F5 的另一半）；
//   · 不可用的挂载根（卷拔了）仍能右键并卸载 —— 否则那一根永远摘不掉；
//   · 树里一个绝对路径都不出现，且**根本不去调** `GET /library/mounts`（唯一带 abs_path 的端点）。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'

const ABS_PATH = '/Users/someone/Documents/Omada/工作区'

const { api, pickFolder } = vi.hoisted(() => ({
  api: {
    tree: vi.fn(),
    mounts: vi.fn(),
    addMount: vi.fn(),
    patchMount: vi.fn(),
    removeMount: vi.fn(),
    trashFile: vi.fn(),
    moveFile: vi.fn()
  },
  pickFolder: vi.fn()
}))

vi.mock('@shared/api/library', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  createLibraryApi: () => api
}))
vi.mock('@shared/components/settings/custom-ai/shared', () => ({
  resolveApiBaseUrl: () => 'http://127.0.0.1:8200/api'
}))
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ settings: { pickFolder } })
}))
// 「添加文件夹」「在访达中显示」只有桌面应用做得到：这里按桌面端测。
vi.mock('@shared/ipc/client', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  canInvokeElectronIpc: () => true
}))

import i18n from '@shared/i18n'
import { __resetToastStore, useToastStore } from '@shared/state/toast'
import { LibraryTreePanel } from '@shared/components/library/LibraryTreePanel'
import { useCommandContext } from '@shared/state/command-context'
import type { LibraryMountSummary, LibraryTreeResponse } from '@shared/api/types/library'

const FOLDER_ACTIONS = { create: vi.fn(), rename: vi.fn(), trash: vi.fn(), dialog: null }

await i18n.changeLanguage('en-US')

function mount(over: Partial<LibraryMountSummary> = {}): LibraryMountSummary {
  return {
    id: 7,
    label: '工作区',
    path: '@工作区',
    mode: 'rw',
    status: 'ok',
    file_count: 12,
    ...over
  }
}

function tree(mounts: LibraryMountSummary[]): LibraryTreeResponse {
  return {
    folders: [
      { path: 'my-docs', parent_path: '', name: 'my-docs', mount_id: 0, file_count: 2 },
      ...mounts.map((m) => ({
        path: m.path,
        parent_path: '',
        name: m.path,
        mount_id: m.id,
        file_count: m.file_count
      }))
    ],
    mounts,
    file_count: 14
  }
}

function renderTree(selectedPath = 'my-docs'): void {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  render(
    <QueryClientProvider client={qc}>
      <LibraryTreePanel
        selectedPath={selectedPath}
        expanded={new Set(['__mounts__'])}
        searchQuery=""
        onSearchChange={vi.fn()}
        onSelectFolder={vi.fn()}
        onExpandedChange={vi.fn()}
        onNewMarkdown={vi.fn()}
        onImport={vi.fn()}
        onReveal={vi.fn()}
        onOpenDraft={vi.fn()}
        folderActions={FOLDER_ACTIONS}
      />
    </QueryClientProvider>
  )
}

/** 右键挂载根，返回菜单里可见的动作名。 */
async function openMountMenu(): Promise<string[]> {
  const row = await screen.findByText('工作区')
  fireEvent.contextMenu(row.closest('button') as HTMLElement)
  await screen.findByRole('menu')
  return Array.from(document.querySelectorAll('[role="menu"] [role="menuitem"]')).map(
    (el) => el.textContent?.trim() ?? ''
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  __resetToastStore()
  api.tree.mockResolvedValue(tree([mount()]))
  api.patchMount.mockResolvedValue({})
  api.removeMount.mockResolvedValue({})
  api.addMount.mockResolvedValue({})
})
afterEach(cleanup)

describe('挂载根节点菜单', () => {
  test('可写挂载根给出新建文件夹 / 改名 / 切只读 / 访达 / 移除', async () => {
    renderTree()
    expect(await openMountMenu()).toEqual([
      'New folder',
      'Rename label',
      'Set to read-only',
      'Reveal in Finder',
      'Remove from Library'
    ])
  })

  test('只读挂载根照样能改名与切回可写（不被 readonly 短路吃掉）', async () => {
    api.tree.mockResolvedValue(tree([mount({ mode: 'ro' })]))
    renderTree()
    expect(await openMountMenu()).toContain('Set to writable')
  })

  test('锁形图标悬停说明这个文件夹为什么不能改', async () => {
    api.tree.mockResolvedValue(tree([mount({ mode: 'ro' })]))
    renderTree()
    const row = (await screen.findByText('工作区')).closest('button') as HTMLElement
    fireEvent.mouseEnter(row.querySelector('.lucide-lock')?.parentElement as HTMLElement)
    expect(screen.getByRole('tooltip').textContent).toBe(i18n.t('library.mount.roHint'))
  })

  test('内置根的菜单顶上写明 Agent 能做什么', async () => {
    renderTree()
    fireEvent.contextMenu(screen.getByText(i18n.t('library.tree.roots.agent-docs')))
    const menu = await screen.findByRole('menu')
    expect(menu.textContent).toContain(i18n.t('library.tree.rootHint.agent-docs'))
  })

  test('不可用的挂载根只剩「从资料库移除」，但那一项必须还在（否则这根摘不掉）', async () => {
    api.tree.mockResolvedValue(tree([mount({ status: 'unavailable' })]))
    renderTree()
    expect(await openMountMenu()).toEqual(['Remove from Library'])
  })
})

describe('节点菜单的说明', () => {
  test('「从资料库移除」下面写明磁盘上的文件不动', async () => {
    renderTree()
    await openMountMenu()
    expect(screen.getByText(i18n.t('library.tree.menu.unmountHint'))).toBeTruthy()
  })

  test('内置根的菜单用界面上的名字，读屏器不会念出内部代号', async () => {
    renderTree()
    fireEvent.contextMenu((await screen.findByText('My docs')).closest('button') as HTMLElement)
    expect((await screen.findByRole('menu')).getAttribute('aria-label')).toContain('My docs')
  })
})

describe('从资料库移除（F5：不删行、不动磁盘）', () => {
  const REMOVED = { id: 7, abs_path: ABS_PATH, label: '工作区', mode: 'rw', status: 'unmounted' }
  const lastToast = () => useToastStore.getState().items.at(-1)

  async function removeFromMenu(): Promise<void> {
    renderTree()
    await openMountMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Remove from Library' }))
    await waitFor(() => expect(api.removeMount).toHaveBeenCalledWith(7))
  }

  test('不弹确认，只发 removeMount，一个文件端点都不碰', async () => {
    api.removeMount.mockResolvedValue(REMOVED)
    await removeFromMenu()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(api.trashFile).not.toHaveBeenCalled()
    expect(api.moveFile).not.toHaveBeenCalled()
  })

  test('撤销 = 用原来的路径、标签和权限重新添加', async () => {
    api.removeMount.mockResolvedValue(REMOVED)
    await removeFromMenu()
    await waitFor(() => expect(lastToast()?.action?.kind).toBe('undo'))
    expect(lastToast()?.title).toContain('工作区')

    lastToast()!.action!.onClick()
    await waitFor(() => expect(api.addMount).toHaveBeenCalledWith(ABS_PATH, '工作区', 'rw'))
  })

  test('磁盘没接上时不给撤销，说明以后怎么加回来', async () => {
    api.tree.mockResolvedValue(tree([mount({ status: 'unavailable' })]))
    api.removeMount.mockResolvedValue(REMOVED)
    await removeFromMenu()
    await waitFor(() => expect(lastToast()?.variant).toBe('success'))
    expect(lastToast()?.action).toBeUndefined()
    expect(lastToast()?.detail).toMatch(/Add folder/)
  })

  test('移除失败时说清没成', async () => {
    api.removeMount.mockRejectedValue(new Error('boom'))
    await removeFromMenu()
    await waitFor(() => expect(lastToast()?.variant).toBe('error'))
    expect(lastToast()?.title).toContain('工作区')
    expect(screen.getByText('工作区')).toBeTruthy()
  })

  test('不可用的原因挂在整行上，读屏器念得到', async () => {
    api.tree.mockResolvedValue(tree([mount({ status: 'unavailable' })]))
    renderTree()
    const row = (await screen.findByText('工作区')).closest('button')!
    expect(row.getAttribute('aria-description')).toBe(i18n.t('library.tree.mountUnavailable'))
  })
})

describe('切只读（F5：不拒切）', () => {
  test('点一下就 PATCH mode=ro，不弹「有文件正在编辑」之类的拦截', async () => {
    renderTree()
    await openMountMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Set to read-only' }))

    await waitFor(() => expect(api.patchMount).toHaveBeenCalledWith(7, { mode: 'ro' }))
    // 中间没有任何确认对话框 —— 唯一的 dialog 角色只会来自改名。
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  test('只读态点「设为可写」发 mode=rw', async () => {
    api.tree.mockResolvedValue(tree([mount({ mode: 'ro' })]))
    renderTree()
    await openMountMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Set to writable' }))

    await waitFor(() => expect(api.patchMount).toHaveBeenCalledWith(7, { mode: 'rw' }))
  })
})

describe('⌘K：选中挂载根时', () => {
  function mountCommands(): { id: string; label: string; enabled?: boolean; run: () => void }[] {
    return useCommandContext
      .getState()
      .registrations.filter((group) => group.title === 'Mounted folder · 工作区')
      .flatMap((group) => group.commands)
  }

  test('列出改标签、设为只读、从资料库移除；设为只读发 PATCH mode=ro', async () => {
    renderTree('@工作区')
    await waitFor(() =>
      expect(mountCommands().map((c) => c.id)).toEqual(['rename-label', 'toggle-mode', 'unmount'])
    )
    const toggle = mountCommands().find((c) => c.id === 'toggle-mode')!
    expect(toggle.label).toBe('Set to read-only')
    act(() => toggle.run())
    await waitFor(() => expect(api.patchMount).toHaveBeenCalledWith(7, { mode: 'ro' }))
  })

  test('选中的不是挂载根：这组不出现', async () => {
    renderTree('my-docs')
    await screen.findByText('工作区')
    expect(mountCommands()).toEqual([])
  })
})

describe('重命名标签', () => {
  test('改完发 PATCH label', async () => {
    renderTree()
    await openMountMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename label' }))

    const input = (await screen.findByRole('dialog')).querySelector('input') as HTMLInputElement
    expect(input.value).toBe('工作区')
    fireEvent.change(input, { target: { value: '招投标' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save label' }))

    await waitFor(() => expect(api.patchMount).toHaveBeenCalledWith(7, { label: '招投标' }))
  })
})

describe('添加文件夹', () => {
  test('走系统目录对话框 → 确认面板 → POST /library/mounts', async () => {
    pickFolder.mockResolvedValue(ABS_PATH)
    renderTree()
    fireEvent.click(await screen.findByRole('button', { name: 'Add folder' }))

    // 显示名默认取末段目录名。
    const input = (await screen.findByRole('dialog')).querySelector('input') as HTMLInputElement
    await waitFor(() => expect(input.value).toBe('工作区'))
    const dialog = screen.getByRole('dialog')
    fireEvent.click(
      Array.from(dialog.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === 'Add folder'
      ) as HTMLElement
    )

    await waitFor(() => expect(api.addMount).toHaveBeenCalledWith(ABS_PATH, '工作区', 'rw'))
  })

  test('用户在系统对话框里取消 = 不弹我们的面板', async () => {
    pickFolder.mockResolvedValue(null)
    renderTree()
    fireEvent.click(await screen.findByRole('button', { name: 'Add folder' }))

    await waitFor(() => expect(pickFolder).toHaveBeenCalled())
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  test('服务端拒挂时说清原因和下一步，不露原始报错，面板不关', async () => {
    pickFolder.mockResolvedValue(ABS_PATH)
    const err = Object.assign(new Error('directory has 84207 files (limit 20000)'), {
      code: 'E_INVALID_ARG',
      data: { reason: 'mount_too_many', file_count: 84207 }
    })
    api.addMount.mockRejectedValue(err)
    renderTree()
    fireEvent.click(await screen.findByRole('button', { name: 'Add folder' }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(
      Array.from(dialog.querySelectorAll('button')).find(
        (b) => b.textContent?.trim() === 'Add folder'
      ) as HTMLElement
    )

    expect(await screen.findByText(/It has at least 84,207 files.*Choose a smaller subfolder/)).toBeTruthy()
    expect(screen.queryByText(/directory has 84207 files/)).toBeNull()
    expect(screen.getByRole('dialog')).toBeTruthy()
  })
})

describe('添加文件夹：表单', () => {
  test('回车就提交；扫描期间按钮说明在做什么，取消和关闭都拦住；加好了给回执', async () => {
    pickFolder.mockResolvedValue(ABS_PATH)
    let finish: (value: unknown) => void = () => undefined
    api.addMount.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve
        })
    )
    renderTree()
    fireEvent.click(await screen.findByRole('button', { name: 'Add folder' }))
    const dialog = await screen.findByRole('dialog')
    const input = dialog.querySelector('input') as HTMLInputElement
    await waitFor(() => expect(input.value).toBe('工作区'))
    fireEvent.submit(input.closest('form') as HTMLFormElement)

    await waitFor(() => expect(api.addMount).toHaveBeenCalledWith(ABS_PATH, '工作区', 'rw'))
    expect(await screen.findByRole('button', { name: i18n.t('library.mount.adding') })).toBeTruthy()
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: i18n.t('common.cancel') }).disabled
    ).toBe(true)
    fireEvent.keyDown(dialog, { key: 'Escape' })
    expect(screen.getByRole('dialog')).toBeTruthy()

    finish({ ...mount(), abs_path: ABS_PATH })
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(useToastStore.getState().items.at(-1)?.title).toBe(
      i18n.t('library.mount.addedToast', { label: '工作区', n: 12 })
    )
  })
})

describe('改显示名：表单', () => {
  test('回车就保存', async () => {
    renderTree()
    await openMountMenu()
    fireEvent.click(screen.getByRole('menuitem', { name: 'Rename label' }))
    const input = (await screen.findByRole('dialog')).querySelector('input') as HTMLInputElement
    fireEvent.change(input, { target: { value: '招投标' } })
    fireEvent.submit(input.closest('form') as HTMLFormElement)
    await waitFor(() => expect(api.patchMount).toHaveBeenCalledWith(7, { label: '招投标' }))
  })
})

describe('绝对路径不进树（design §8.2）', () => {
  test('树里既不显示绝对路径，也不去调唯一带 abs_path 的 /library/mounts', async () => {
    renderTree()
    await screen.findByText('工作区')

    expect(document.body.textContent).not.toContain(ABS_PATH)
    expect(document.body.textContent).not.toContain('/Users/')
    expect(api.mounts).not.toHaveBeenCalled()
  })
})
