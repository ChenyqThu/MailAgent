// @vitest-environment happy-dom

import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ToolCallMessagePartProps } from '@assistant-ui/react'

import i18n from '@shared/i18n'
import { PlanCard } from '@shared/assistant/tools/generic/PlanCard'
import { ProcessTimelineContext } from '@shared/assistant/tools/generic/processTimelineContext'

await i18n.changeLanguage('zh-CN')

function mockProps(over: Partial<ToolCallMessagePartProps>): ToolCallMessagePartProps {
  return {
    type: 'tool-call',
    toolName: 'plan_update',
    toolCallId: 'plan-1',
    args: {},
    argsText: '{}',
    result: undefined,
    isError: undefined,
    status: { type: 'complete' },
    approval: undefined,
    addResult: vi.fn(),
    resume: vi.fn(),
    respondToApproval: vi.fn(),
    ...over
  } as unknown as ToolCallMessagePartProps
}

afterEach(cleanup)

describe('PlanCard — timeline compact row & top-level folding', () => {
  test('renders a compact 1-line trace row when inside ProcessTimelineContext', () => {
    render(
      <ProcessTimelineContext.Provider value={true}>
        <PlanCard
          {...mockProps({
            result: {
              goal: '整理季度发布检查清单',
              steps: [
                { id: 's1', title: '搜索邮件', status: 'done' },
                { id: 's2', title: '核对进度', status: 'done' },
                { id: 's3', title: '撰写纪要', status: 'in_progress' },
                { id: 's4', title: '发送汇总', status: 'pending' }
              ]
            }
          })}
        />
      </ProcessTimelineContext.Provider>
    )

    const compact = screen.getByTestId('plan-card-compact')
    expect(compact).toBeTruthy()
    expect(compact.textContent).toContain(
      i18n.t('chat.planCard.updatedStep', { done: 2, total: 4 })
    )
    expect(screen.getByText('整理季度发布检查清单')).toBeTruthy()
    expect(screen.queryByText('搜索邮件')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })

  test('folds excess completed prefix steps (> 2) into a collapsible toggle on top-level PlanCard', () => {
    const { container } = render(
      <PlanCard
        {...mockProps({
          result: {
            goal: '排查 Redis 超时并输出修复方案',
            steps: [
              { id: 's1', title: '检索历史告警', status: 'done' },
              { id: 's2', title: '读取连接池日志', status: 'done' },
              { id: 's3', title: '对比配置变更', status: 'done' },
              { id: 's4', title: '确认慢查询模式', status: 'done' },
              { id: 's5', title: '验证补丁脚本', status: 'in_progress', note: '正在本地回归' },
              { id: 's6', title: '整理复盘邮件', status: 'pending' }
            ]
          }
        })}
      />
    )

    const toggle = screen.getByRole('button', {
      name: i18n.t('chat.planCard.completedFolded', { count: 2 })
    })
    expect(toggle.getAttribute('aria-expanded')).toBe('false')

    const regionId = toggle.getAttribute('aria-controls')
    expect(regionId).toBeTruthy()
    const foldedRegion = document.getElementById(regionId!)
    expect(foldedRegion?.hasAttribute('inert')).toBe(true)
    expect(foldedRegion?.textContent).toContain('检索历史告警')
    expect(foldedRegion?.textContent).toContain('读取连接池日志')
    expect(foldedRegion?.textContent).not.toContain('对比配置变更')

    // Visible steps render outside the folded region with shared StepIcon states; the active rail
    // segment is static (the running icon is the one loop on the row).
    expect(screen.getByText('对比配置变更')).toBeTruthy()
    expect(screen.getByText('确认慢查询模式')).toBeTruthy()
    expect(screen.getByText('验证补丁脚本')).toBeTruthy()
    expect(screen.getByText('整理复盘邮件')).toBeTruthy()
    const outsideFold = Array.from(container.querySelectorAll('svg.aa-si')).filter(
      (icon) => !foldedRegion?.contains(icon)
    )
    expect(outsideFold.map((icon) => icon.getAttribute('data-state'))).toEqual([
      'done',
      'done',
      'running',
      'todo'
    ])
    expect(container.querySelector('.plan-rail-shimmer')).toBeNull()

    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(foldedRegion?.hasAttribute('inert')).toBe(false)
  })

  test('does not fold when <= 2 contiguous prefix steps are done', () => {
    render(
      <PlanCard
        {...mockProps({
          result: {
            goal: '两步前置完成的计划',
            steps: [
              { id: 's1', title: '步骤一', status: 'done' },
              { id: 's2', title: '步骤二', status: 'done' },
              { id: 's3', title: '步骤三', status: 'in_progress' },
              { id: 's4', title: '步骤四', status: 'pending' }
            ]
          }
        })}
      />
    )

    expect(screen.queryAllByRole('button')).toHaveLength(0)
    expect(screen.getByText('步骤一')).toBeTruthy()
    expect(screen.getByText('步骤二')).toBeTruthy()
    expect(screen.getByText('步骤三')).toBeTruthy()
    expect(screen.getByText('步骤四')).toBeTruthy()
  })

  test('only folds contiguous leading done steps (stops at non-done step)', () => {
    render(
      <PlanCard
        {...mockProps({
          result: {
            goal: '非连续完成步骤',
            steps: [
              { id: 's1', title: '前置一步', status: 'done' },
              { id: 's2', title: '阻塞步骤', status: 'blocked' },
              { id: 's3', title: '后置步骤一', status: 'done' },
              { id: 's4', title: '后置步骤二', status: 'done' },
              { id: 's5', title: '后置步骤三', status: 'done' }
            ]
          }
        })}
      />
    )

    expect(screen.queryAllByRole('button')).toHaveLength(0)
    expect(screen.getByText('前置一步')).toBeTruthy()
    expect(screen.getByText('阻塞步骤')).toBeTruthy()
  })
})
