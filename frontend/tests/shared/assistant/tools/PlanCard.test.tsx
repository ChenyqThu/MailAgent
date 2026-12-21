// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import type { ToolCallMessagePartProps } from '@assistant-ui/react'
import { afterEach, describe, expect, test, vi } from 'vitest'

import i18n from '@shared/i18n'
import { PlanCard } from '@shared/assistant/tools/generic/PlanCard'

await i18n.changeLanguage('en-US')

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

describe('PlanCard', () => {
  test('renders the normalized result with all statuses including unavailable', () => {
    render(
      <PlanCard
        {...mockProps({
          result: {
            goal: 'Prepare the launch review',
            steps: [
              { id: 's1', title: 'Read the email', status: 'done' },
              { id: 's2', title: 'Check Notion', status: 'in_progress', note: 'Two pages left' },
              { id: 's3', title: 'Add calendar event', status: 'unavailable' }
            ]
          }
        })}
      />
    )

    expect(screen.getByText('Prepare the launch review')).toBeTruthy()
    expect(screen.getByText('Two pages left')).toBeTruthy()
    expect(screen.getByText('Unavailable')).toBeTruthy()
    expect(screen.queryAllByRole('button')).toHaveLength(0)
  })

  test('renders legacy persisted parts whose plan exists only in args', () => {
    render(
      <PlanCard
        {...mockProps({
          args: {
            goal: 'Legacy plan',
            steps: [{ id: 'legacy-1', title: 'Recover history', status: 'blocked' }]
          }
        })}
      />
    )

    expect(screen.getByText('Legacy plan')).toBeTruthy()
    expect(screen.getByText('Recover history')).toBeTruthy()
    expect(screen.getByText('Blocked')).toBeTruthy()
  })
})

describe('PlanCard — 步骤图标走共享 StepIcon', () => {
  const STEPS = [
    { id: 's1', title: 'Read the email', status: 'done' },
    { id: 's2', title: 'Check Notion', status: 'in_progress' },
    { id: 's3', title: 'Draft reply', status: 'pending' },
    { id: 's4', title: 'Book room', status: 'blocked' },
    { id: 's5', title: 'Add calendar event', status: 'unavailable' }
  ]

  function stepIcons(container: HTMLElement): (string | null)[] {
    return Array.from(container.querySelectorAll('li')).map(
      (li) => li.querySelector('svg.aa-si')?.getAttribute('data-state') ?? null
    )
  }

  test('pending / in_progress / done / blocked 对应 todo / running / done / failed；unavailable 保留原图标', () => {
    const { container } = render(
      <PlanCard {...mockProps({ result: { goal: 'Plan', steps: STEPS } })} />
    )
    expect(stepIcons(container)).toEqual(['done', 'running', 'todo', 'failed', null])
    const unavailable = container.querySelectorAll('li')[4]!
    expect(unavailable.querySelector('svg')).toBeTruthy()
  })

  test('同一步状态变化是同一个图标原地变形，不重挂', () => {
    const plan = (status: string): ToolCallMessagePartProps =>
      mockProps({ result: { goal: 'Plan', steps: [{ id: 's1', title: 'Step', status }] } })
    const { container, rerender } = render(<PlanCard {...plan('in_progress')} />)
    const icon = container.querySelector('svg.aa-si')
    expect(icon?.getAttribute('data-state')).toBe('running')
    rerender(<PlanCard {...plan('done')} />)
    expect(container.querySelector('svg.aa-si')).toBe(icon)
    expect(icon?.getAttribute('data-state')).toBe('done')
  })

  test('进行中的轨道段是静态的：图标已经在转，不再叠第二处循环', () => {
    const { container } = render(
      <PlanCard {...mockProps({ result: { goal: 'Plan', steps: STEPS } })} />
    )
    expect(container.querySelector('.plan-rail-shimmer')).toBeNull()
    expect(container.querySelector('.plan-check-draw')).toBeNull()
    expect(container.querySelector('.animate-spin')).toBeNull()
  })

  test('减少动效：步骤图标带 data-reduced，样式据此停转、直接切换', () => {
    const { container } = render(
      <PlanCard {...mockProps({ result: { goal: 'Plan', steps: STEPS } })} />
    )
    const icons = container.querySelectorAll('svg.aa-si')
    expect(icons.length).toBe(4)
    for (const icon of icons) expect(icon.getAttribute('data-reduced')).toBe('true')
  })
})
