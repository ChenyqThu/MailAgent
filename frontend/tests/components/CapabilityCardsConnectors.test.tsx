// @vitest-environment happy-dom
//
// MCP connector PR4 T3 —— CapabilityCards 第七「外部服务」卡（connector 级 grant，
// 档位 关/只读/可写）。钉住的语义：
//   • 存量 'write' 显示为「可写」档 active（display 向上取整，绝不低报权限）
//   • 点击当前显示档 = no-op（防存量 'write' 被 canonical 写入无声升成 'update'）
//   • 点「可写」→ canonical 写入 'update'（天花板）
//   • 已断开 / registry 已消失但有存量 grant 的 connector 行仍可见可改（标「未连接」）
//   • flags.connectorToolsEnabled=false → 档位禁用 + 提示
//   • 无行 → 空态文案
//   • zh / en connectors 子树 key 对齐（含 tier 三档字面量）
import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ComponentProps } from 'react'

const mockConnectorTools = vi.fn()
vi.mock('@shared/hooks/useMailApi', () => ({
  useMailApi: () => ({ connector: { tools: mockConnectorTools } })
}))

import i18n from '@shared/i18n'
import { CapabilityCards } from '../../src/shared/components/agents/custom-agent/CapabilityCards'
import zhCommon from '../../src/shared/i18n/locales/zh-CN'
import enCommon from '../../src/shared/i18n/locales/en-US'

await i18n.changeLanguage('zh-CN')

afterEach(cleanup)

type Props = ComponentProps<typeof CapabilityCards>

function renderCards(over: Partial<Props> = {}): Props & { rerender: (next: Partial<Props>) => void } {
  const props: Props = {
    selectedTools: [],
    onSelectedToolsChange: vi.fn(),
    grantWeb: 'off',
    onGrantWebChange: vi.fn(),
    grantExec: false,
    onGrantExecChange: vi.fn(),
    grantSessions: 'own',
    onGrantSessionsChange: vi.fn(),
    agentTitle: '测试 Agent',
    triggerKind: null,
    flags: {},
    toolOptions: { tools: [], defaults: [] },
    connectorOptions: [{ id: 'notion', label: 'Notion', status: 'connected' }],
    grantConnectors: {},
    onGrantConnectorsChange: vi.fn(),
    ...over
  }
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })
  const view = render(
    <QueryClientProvider client={qc}>
      <CapabilityCards {...props} />
    </QueryClientProvider>
  )
  return {
    ...props,
    rerender: (next) =>
      view.rerender(
        <QueryClientProvider client={qc}>
          <CapabilityCards {...props} {...next} />
        </QueryClientProvider>
      )
  }
}

describe('CapabilityCards — 第七「外部服务」卡（connector grant 三档）', () => {
  test("存量 'write' 显示「可写」active；点当前档 no-op（不升成 update），换档仍可用", () => {
    const onChange = vi.fn()
    renderCards({
      grantConnectors: { notion: 'write' },
      onGrantConnectorsChange: onChange
    })
    const writable = screen.getByRole('button', { name: 'Notion: 可写' })
    expect(writable.getAttribute('aria-pressed')).toBe('true')
    // 🔴 no-op 闸：点当前显示档不发 onChange —— 否则 'write' 会被 canonical 写入升成 'update'
    fireEvent.click(writable)
    expect(onChange).not.toHaveBeenCalled()
    // 可写档在场 → danger warn 文案（引用 connectorCeiling 语汇的权限上限说明）
    expect(screen.getByText(/权限上限/)).toBeTruthy()
    // 换档仍可用：点「只读」→ 'read'
    fireEvent.click(screen.getByRole('button', { name: 'Notion: 只读' }))
    expect(onChange).toHaveBeenCalledWith({ notion: 'read' })
  })

  test("点「可写」→ canonical 写入 'update'（天花板档）", () => {
    const onChange = vi.fn()
    renderCards({ onGrantConnectorsChange: onChange })
    fireEvent.click(screen.getByRole('button', { name: 'Notion: 可写' }))
    expect(onChange).toHaveBeenCalledWith({ notion: 'update' })
  })

  test('已断开 / registry 已消失但有存量 grant 的行仍可见可改（标「未连接」）', () => {
    const onChange = vi.fn()
    renderCards({
      connectorOptions: [{ id: 'notion', label: 'Notion', status: 'disconnected' }],
      grantConnectors: { notion: 'read', ghost_svc: 'update' },
      onGrantConnectorsChange: onChange
    })
    // notion（registry 在、已断开）与 ghost_svc（registry 都没有 → label 退化为 id）都在场
    expect(screen.getByRole('button', { name: 'Notion: 只读' }).getAttribute('aria-pressed')).toBe(
      'true'
    )
    expect(
      screen.getByRole('button', { name: 'ghost_svc: 可写' }).getAttribute('aria-pressed')
    ).toBe('true')
    expect(screen.getAllByText('未连接')).toHaveLength(2)
    // 仍可改：关掉 ghost_svc → map 只剩 notion（绝不静默丢 grant，删除是显式操作）
    fireEvent.click(screen.getByRole('button', { name: 'ghost_svc: 关闭' }))
    expect(onChange).toHaveBeenCalledWith({ notion: 'read' })
  })

  test('flags.connectorToolsEnabled=false → 档位禁用 + 提示', () => {
    const onChange = vi.fn()
    renderCards({
      flags: { connectorToolsEnabled: false },
      grantConnectors: { notion: 'read' },
      onGrantConnectorsChange: onChange
    })
    const btn = screen.getByRole('button', { name: 'Notion: 关闭' }) as HTMLButtonElement
    expect(btn.disabled).toBe(true)
    fireEvent.click(btn)
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByText(/外部服务连接目前在全局关着/)).toBeTruthy()
  })

  test('无已连接服务且无 grant → 空态文案（未连接的 registry 项不成行）', () => {
    renderCards({
      connectorOptions: [{ id: 'notion', label: 'Notion', status: 'disconnected' }]
    })
    expect(screen.getByText(/还没有连接任何外部服务/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: /Notion:/ })).toBeNull()
  })

  test('zh / en connectors 子树 key 对齐（tier 钉死 off/read/write 三档）', () => {
    const zh = zhCommon.agents.custom.capabilityCards.connectors
    const en = enCommon.agents.custom.capabilityCards.connectors
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
    expect(Object.keys(zh.tier).sort()).toEqual(Object.keys(en.tier).sort())
    expect(Object.keys(zh.tier).sort()).toEqual(['off', 'read', 'write'])
  })

  test('工具清单没读到：说没读到并给重新加载，不说「还没有同步工具」', async () => {
    mockConnectorTools.mockRejectedValueOnce(new Error('boom'))
    renderCards({ grantConnectors: { notion: 'read' }, onGrantConnectorToolsChange: vi.fn() })
    fireEvent.click(screen.getByRole('button', { name: /工具白名单/ }))
    expect(await screen.findByText('没能读取这个服务的工具清单。')).toBeTruthy()
    expect(screen.queryByText(/还没有同步工具/)).toBeNull()
    mockConnectorTools.mockResolvedValueOnce([
      { name: 'notion_search', crud_type: 'read', description: '', orphan: false }
    ])
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    expect(await screen.findByRole('button', { name: 'notion_search' })).toBeTruthy()
  })

  test('工具清单真的为空：才指引去同步', async () => {
    mockConnectorTools.mockResolvedValueOnce([])
    renderCards({ grantConnectors: { notion: 'read' }, onGrantConnectorToolsChange: vi.fn() })
    fireEvent.click(screen.getByRole('button', { name: /工具白名单/ }))
    expect(await screen.findByText(/还没有同步工具/)).toBeTruthy()
  })
})

describe('CapabilityCards — 不常用的能力收进「更多能力」', () => {
  const folded = (title: string): boolean =>
    screen.getByRole('heading', { name: title }).closest('[inert]') !== null

  test('默认只摆邮件、日历、联网、资料库，其余收起，标题带数量', () => {
    renderCards({ connectorOptions: [] })
    for (const title of ['邮件', '日历', '联网', '资料库']) expect(folded(title)).toBe(false)
    for (const title of ['知识', '对话', '报告', '命令与本机文件', '外部服务']) {
      expect(folded(title)).toBe(true)
    }
    const more = screen.getByRole('button', { name: /更多能力（5）/ })
    expect(more.getAttribute('aria-expanded')).toBe('false')
    fireEvent.click(more)
    expect(folded('命令与本机文件')).toBe(false)
  })

  test('打开时已开启的能力摆在外面；之后在折叠里打开的不跳出去，折叠头列出名字', () => {
    const view = renderCards({ grantExec: true, grantConnectors: {} })
    expect(folded('命令与本机文件')).toBe(false)
    expect(screen.getByRole('button', { name: /更多能力（4）/ })).toBeTruthy()
    view.rerender({ grantConnectors: { notion: 'read' } })
    expect(folded('外部服务')).toBe(true)
    expect(screen.getByRole('button', { name: /已开启：外部服务/ })).toBeTruthy()
  })

  test('新建时最上面一句话说它现在能用什么', () => {
    renderCards({ summary: true, grantWeb: 'gated' })
    const line = document.querySelector('[data-capability-summary]')?.textContent ?? ''
    expect(line).toMatch(/^它现在能用：邮件（读取）/)
    expect(line).toContain('联网（仅允许白名单域名）')
    expect(line).not.toContain('日历')
  })

  test('不传 summary 不出这句话', () => {
    renderCards()
    expect(document.querySelector('[data-capability-summary]')).toBeNull()
  })
})

describe('CapabilityCards — 运行命令总开关关着', () => {
  test('正文不出现变量名，变量名只在技术详情里', () => {
    renderCards({ flags: { execToolsEnabled: false } })
    const guidance = screen.getByText(/运行命令目前在全局关着/)
    expect(guidance.textContent).not.toContain('MAILAGENT_OPENNESS_EXEC_TOOLS')
    fireEvent.click(screen.getByRole('button', { name: /技术详情/ }))
    expect(screen.getByText(/MAILAGENT_OPENNESS_EXEC_TOOLS=true/)).toBeTruthy()
  })
})
