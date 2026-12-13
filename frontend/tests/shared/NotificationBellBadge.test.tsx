// @vitest-environment happy-dom
//
// 铃铛徽标三档呈现（M3 批 C5 收编 TitleBar 旧徽标）。判据本身在 notificationModel.test.ts；
// 这里测的是**只有真渲染才暴露**的接线：哪一档在什么条件下真的出现在 chrome 上，以及
// tooltip / aria 有没有把数报出去。
//
// 🔴 值得测的那一条是「未读 0 + 有活跃待办」：收编 AgentPendingBadge 前这台机器上有两枚
// 徽标，审批挂着时 chrome 上恒有东西；收编后只剩铃铛，而铃铛的主口径（未读）是 edge 型，
// 读过一眼就清零 —— 待办点是唯一还能表达「还有事没批」的像素，掉了没有别的测试会红。
//
// 数据层整块 mock（`./hooks`）：本组件对通知面板只做开合，请求真假与这三档无关。

import { useRef, useState } from 'react'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import i18n from '../../src/shared/i18n'
import type { NotificationUnreadCount } from '../../src/shared/api/types/notifications'
import { Popmenu } from '../../src/shared/components/ui/Popmenu'
import { useToastInsetStore } from '../../src/shared/state/toast-inset'

const hoisted = vi.hoisted(() => ({
  unreadData: undefined as NotificationUnreadCount | undefined,
  onSnooze: vi.fn(),
  withPortalMenu: false
}))

vi.mock('@shared/components/notifications/hooks', () => ({
  useNotificationUnreadCount: () => ({ data: hoisted.unreadData })
}))
// 面板内容与本测试无关（它自己有 NotificationPanel.test.tsx）；桩掉省去整棵查询树。
// withPortalMenu=true 时挂真 Popmenu portal（含 Snooze 子菜单）用于验证 z-[59] 遮罩协同。
vi.mock('@shared/components/notifications/NotificationPanel', () => ({
  NotificationPanel: () => {
    const [menuOpen, setMenuOpen] = useState(false)
    const triggerRef = useRef<HTMLButtonElement>(null)
    return (
      <div data-testid="stub-panel">
        {hoisted.withPortalMenu ? (
          <>
            <button
              ref={triggerRef}
              type="button"
              data-testid="stub-more-btn"
              onClick={() => setMenuOpen((v) => !v)}
            >
              more
            </button>
            {menuOpen ? (
              <Popmenu
                open
                onClose={() => setMenuOpen(false)}
                ariaLabel="row actions"
                triggerRef={triggerRef}
                portal
                align="end"
                width={208}
                items={[
                  {
                    kind: 'submenu',
                    id: 'snooze',
                    label: '稍后提醒',
                    items: [
                      {
                        kind: 'action',
                        id: '1h',
                        label: '1 小时后',
                        onSelect: () => hoisted.onSnooze('1h')
                      }
                    ]
                  }
                ]}
              />
            ) : null}
          </>
        ) : null}
      </div>
    )
  }
}))

const { NotificationBellBadge } =
  await import('../../src/shared/components/notifications/NotificationBellBadge')

await i18n.changeLanguage('zh-CN')

/** 服务端形状：`unread` 是未读轴，`openActionRequired` 是活跃待办（level 型，不随已读掉）。 */
function counts(unread: number, openActionRequired: number, critical = 0): NotificationUnreadCount {
  return {
    total: unread,
    byCategory: { action_required: 0, reviews: 0, results: unread, system: 0 },
    bySeverity: { info: unread - critical, warn: 0, critical },
    openByCategory: {
      action_required: openActionRequired,
      reviews: 0,
      results: unread,
      system: 0
    }
  }
}

function renderWith(data: NotificationUnreadCount | undefined): HTMLElement {
  hoisted.unreadData = data
  render(<NotificationBellBadge />)
  return screen.getByRole('button')
}

afterEach(() => {
  cleanup()
  hoisted.unreadData = undefined
  hoisted.withPortalMenu = false
  hoisted.onSnooze.mockReset()
})

// owner dogfood 反馈②：未读时顶部提示太弱。形态从「整枚按钮换成计数药丸」改成图标右上角
// 的叠加式数字角标（danger 红）。下面盯的是角标真的在、数上限收得住、critical 有加强档。
describe('NotificationBellBadge — 未读数字角标', () => {
  test('未读 > 0 → 铃铛右上角挂数字角标', () => {
    renderWith(counts(3, 0))
    const badge = screen.getByTestId('notification-unread-badge')
    expect(badge.textContent).toBe('3')
    expect(badge.className).toContain('bg-fail') // danger token，不是 accent
  })

  test('未读 ≥ 100 → 收成 99+（角标不被数字撑破）', () => {
    renderWith(counts(100, 0))
    expect(screen.getByTestId('notification-unread-badge').textContent).toBe('99+')
    cleanup()
    // 边界另一侧：99 仍是实数。
    renderWith(counts(99, 0))
    expect(screen.getByTestId('notification-unread-badge').textContent).toBe('99')
  })

  test('critical 未读 → 同一枚角标加强一档（多一圈同色光晕），且不带动画', () => {
    renderWith(counts(2, 0, 1))
    const badge = screen.getByTestId('notification-unread-badge')
    // 加强 = 多一圈描边，而不是换色 / 加动画（标题栏常驻的东西不该动）。
    expect(badge.style.boxShadow).toContain('--c-fail')
    expect(badge.className).not.toContain('animate')
  })

  test('普通未读 → 只有底色描边，没有 critical 那圈光晕', () => {
    renderWith(counts(2, 0))
    expect(screen.getByTestId('notification-unread-badge').style.boxShadow).not.toContain(
      '--c-fail'
    )
  })

  test('未读 0 → 没有角标（不闪一个 0）', () => {
    renderWith(counts(0, 2))
    expect(screen.queryByTestId('notification-unread-badge')).toBeNull()
  })
})

describe('NotificationBellBadge — 待办点（level 型指示）', () => {
  test('未读 0 + 有活跃待办 → 素图标上挂持久待办点，tooltip 报待办数', () => {
    const button = renderWith(counts(0, 2))
    expect(screen.getByTestId('notification-pending-dot')).toBeTruthy()
    expect(button.textContent).toBe('') // 素图标态：没有计数数字
    expect(button.getAttribute('aria-label')).toBe('通知中心 · 2 项待办')
  })

  test('未读 0 + 无待办 → 素图标，无任何点', () => {
    const button = renderWith(counts(0, 0))
    expect(screen.queryByTestId('notification-pending-dot')).toBeNull()
    expect(button.getAttribute('aria-label')).toBe('通知中心')
  })

  test('未读 > 0 时不叠待办点（计数徽标已经在说话），但 tooltip 两个数都报', () => {
    const button = renderWith(counts(3, 2))
    expect(screen.queryByTestId('notification-pending-dot')).toBeNull()
    expect(button.textContent).toContain('3')
    expect(button.getAttribute('aria-label')).toBe('通知中心 · 3 条未读 · 2 项待办')
  })

  test('计数还没到（请求未回/失败）→ 素图标、无待办点、不闪假的 0', () => {
    const button = renderWith(undefined)
    expect(screen.queryByTestId('notification-pending-dot')).toBeNull()
    expect(button.textContent).toBe('')
    expect(button.getAttribute('aria-label')).toBe('通知中心')
  })
})

describe('NotificationBellBadge — 面板落点', () => {
  // 铃铛在右簇**簇首**，右边还挂着帮助按钮和三个 picker；`.theme-popover` 写死的
  // right:12px 会把 380px 面板整个推到视口右上角（偏出约一个面板宽）。
  test('面板右缘对齐铃铛实测位置，而不是 CSS 的 right:12px', () => {
    Object.defineProperty(window, 'innerWidth', { value: 1000, configurable: true })
    const button = renderWith(counts(0, 0))
    button.getBoundingClientRect = (): DOMRect =>
      ({
        x: 880,
        y: 6,
        top: 6,
        left: 880,
        right: 900,
        bottom: 28,
        width: 20,
        height: 22,
        toJSON: () => ({})
      }) as DOMRect

    fireEvent.click(button)
    const panel = screen.getByRole('dialog')
    expect(panel.style.right).toBe('100px')
  })
})

describe('NotificationBellBadge — 外部点击与失焦关闭', () => {
  test('打开后挂载全屏透明遮罩，点击遮罩即关闭并卸载遮罩', () => {
    const button = renderWith(counts(1, 0))
    fireEvent.click(button)

    const dialog = screen.getByRole('dialog')
    const backdrop = screen.getByTestId('notification-popover-backdrop')
    expect(backdrop.className).toContain('fixed')
    expect(backdrop.className).toContain('inset-0')
    expect(backdrop.className).toContain('z-[59]')
    expect(backdrop.contains(dialog)).toBe(false)

    fireEvent.mouseDown(backdrop)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByTestId('notification-popover-backdrop')).toBeNull()
  })

  test('点击面板内部不会关闭浮窗', () => {
    const button = renderWith(counts(1, 0))
    fireEvent.click(button)

    const panelContent = screen.getByTestId('stub-panel')
    fireEvent.mouseDown(panelContent)
    expect(screen.getByRole('dialog')).toBeTruthy()
  })

  test('点击 portal 行菜单 ([data-popmenu-portal]) 不会误关浮窗', () => {
    const button = renderWith(counts(1, 0))
    fireEvent.click(button)

    const portalMenu = document.createElement('div')
    portalMenu.setAttribute('data-popmenu-portal', 'true')
    const menuAction = document.createElement('button')
    menuAction.type = 'button'
    portalMenu.appendChild(menuAction)
    document.body.appendChild(portalMenu)

    try {
      fireEvent.mouseDown(menuAction)
      expect(screen.getByRole('dialog')).toBeTruthy()
    } finally {
      portalMenu.remove()
    }
  })

  test('捕获阶段监听：外部节点在冒泡阶段 stopPropagation 仍能关闭浮窗', () => {
    const button = renderWith(counts(1, 0))
    fireEvent.click(button)

    const outside = document.createElement('div')
    outside.addEventListener('mousedown', (e) => e.stopPropagation())
    document.body.appendChild(outside)

    try {
      fireEvent.mouseDown(outside)
      expect(screen.queryByRole('dialog')).toBeNull()
    } finally {
      outside.remove()
    }
  })

  test('window blur（如点击原生 WebContentsView 或切换窗口）会关闭浮窗', () => {
    const button = renderWith(counts(1, 0))
    fireEvent.click(button)
    expect(screen.getByRole('dialog')).toBeTruthy()

    fireEvent(window, new Event('blur'))
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  test('再次点击铃铛可切换关闭；Escape 关闭且不抢占已打开的 Popmenu', () => {
    const button = renderWith(counts(1, 0))
    fireEvent.click(button)
    expect(screen.getByRole('dialog')).toBeTruthy()

    fireEvent.click(button)
    expect(screen.queryByRole('dialog')).toBeNull()

    fireEvent.click(button)
    expect(screen.getByRole('dialog')).toBeTruthy()

    const portalMenu = document.createElement('div')
    portalMenu.setAttribute('data-popmenu-portal', 'true')
    document.body.appendChild(portalMenu)
    try {
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(screen.getByRole('dialog')).toBeTruthy()
    } finally {
      portalMenu.remove()
    }

    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  test('真实 Popmenu portal 的 Snooze 子菜单动作在全屏遮罩之上可点击完成，不误关浮窗 (Sugg-1)', () => {
    hoisted.withPortalMenu = true
    const button = renderWith(counts(1, 0))
    fireEvent.click(button)

    fireEvent.click(screen.getByTestId('stub-more-btn'))
    const snoozeRow = screen.getByRole('menuitem', { name: '稍后提醒' })
    fireEvent.mouseDown(snoozeRow)
    fireEvent.click(snoozeRow)

    const oneHourOption = screen.getByRole('menuitem', { name: '1 小时后' })
    expect(oneHourOption.closest('[data-popmenu-portal]')).toBeTruthy()
    fireEvent.mouseDown(oneHourOption)
    fireEvent.click(oneHourOption)

    expect(hoisted.onSnooze).toHaveBeenCalledWith('1h')
    expect(screen.getByRole('dialog')).toBeTruthy()

    fireEvent.mouseDown(screen.getByTestId('notification-popover-backdrop'))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})

describe('NotificationBellBadge — 键盘', () => {
  const pressToggle = (): void => {
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: 'N',
      metaKey: true,
      shiftKey: true
    })
  }

  test('点提示上的「撤销」不关面板', () => {
    const button = renderWith(counts(1, 0))
    fireEvent.click(button)
    render(
      <ul>
        <li data-toast-id="1">
          <button type="button">撤销</button>
        </li>
      </ul>
    )
    fireEvent.mouseDown(screen.getByRole('button', { name: '撤销' }))
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(button.getAttribute('aria-expanded')).toBe('true')
  })

  test('面板开着时提示让到面板左边，关掉后回原位', () => {
    const button = renderWith(counts(1, 0))
    expect(Object.values(useToastInsetStore.getState().insets)).toEqual([])
    fireEvent.click(button)
    const [inset] = Object.values(useToastInsetStore.getState().insets)
    expect(inset).toBeGreaterThanOrEqual(380)
    fireEvent.click(button)
    expect(Object.values(useToastInsetStore.getState().insets)).toEqual([])
  })

  test('⇧⌘N 打开，焦点进浮层；关掉后回到原来的位置', () => {
    renderWith(counts(1, 0))
    render(<button type="button">mail row</button>)
    const row = screen.getByRole('button', { name: 'mail row' })
    row.focus()

    pressToggle()
    const dialog = screen.getByRole('dialog')
    expect(dialog.contains(document.activeElement)).toBe(true)

    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(row)

    pressToggle()
    pressToggle()
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  test('浮层里的单键不落到后面的页面，带 ⌘ 的组合键照常', () => {
    const button = renderWith(counts(1, 0))
    fireEvent.click(button)
    const behind = vi.fn()
    document.addEventListener('keydown', behind)
    try {
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'e' })
      expect(behind).not.toHaveBeenCalled()
      fireEvent.keyDown(screen.getByRole('dialog'), { key: 'k', metaKey: true })
      expect(behind).toHaveBeenCalledTimes(1)
    } finally {
      document.removeEventListener('keydown', behind)
    }
  })

  test('悬停提示带上快捷键，读屏名称不带', () => {
    const button = renderWith(counts(0, 0))
    expect(button.title).toBe('')
    expect(button.getAttribute('aria-keyshortcuts')).toBe('Shift+Meta+N')
    expect(button.getAttribute('aria-label')).not.toContain('⌘')
    fireEvent.mouseEnter(button)
    expect(screen.getByRole('tooltip').textContent).toContain('⇧⌘N')
  })
})
