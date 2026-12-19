// @vitest-environment happy-dom
//
// 中文界面下步骤流里所有可能显示中文的文字用同一个字号类（text-aux，14px），
// 英文界面仍是原型的 text-meta / text-micro。

import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'

import i18n from '@shared/i18n'
import { ActivityStepList } from '@shared/agent-activity/ActivityStepList'
import { MarkLabel } from '@shared/agent-activity/AssistantMark'
import { SharedMotionContext, defaultMotionEnv } from '@shared/agent-activity/motion-env'
import { OutputCard } from '@shared/agent-activity/OutputCard'
import { SwapLine } from '@shared/agent-activity/SwapLine'
import type { ActivityRun, ActivityStep } from '@shared/agent-activity/types'

const env = defaultMotionEnv(true)

afterEach(cleanup)
beforeAll(async () => {
  await i18n.changeLanguage('zh-CN')
})
afterAll(async () => {
  await i18n.changeLanguage('zh-CN')
})

function step(id: string, patch: Partial<ActivityStep> = {}): ActivityStep {
  return {
    id,
    title: '查邮件',
    status: 'pending',
    calls: [],
    outputIds: [],
    lastActivityAt: 0,
    ...patch
  }
}

const run: ActivityRun = {
  id: 'r1',
  phase: 'running',
  activity: 'running',
  seq: 1,
  steps: [
    step('a', {
      status: 'running',
      work: '正在读上周的数据',
      calls: [
        {
          id: 'c1',
          name: 'email_search',
          label: '邮件',
          detail: '搜索「评审」',
          status: 'done',
          durationMs: 420,
          result: '找到 3 封'
        }
      ]
    }),
    step('b', { status: 'needs-me', decisionId: 'd1' }),
    step('c', { status: 'stalled', note: '这一步比预期久' }),
    step('d', { status: 'done', outputIds: ['o1'] })
  ],
  outputs: [{ id: 'o1', kind: 'doc', title: '周报', meta: '3 页' }]
}

function mount(): void {
  render(
    <SharedMotionContext.Provider value={env}>
      <ActivityStepList run={run} claimKey="k" onGoAnswer={() => {}} />
    </SharedMotionContext.Provider>
  )
  fireEvent.click(document.querySelector('[data-tool-toggle]')!)
}

const sizeOf = (el: Element): string[] =>
  el.className.split(/\s+/).filter((c) => /^text-(micro|meta|aux)$/.test(c))

/** 取元素本身或最近的祖先上的字号类（字号写在外层容器上时也算） */
function effectiveSize(el: Element): string {
  for (let cur: Element | null = el; cur; cur = cur.parentElement) {
    const s = sizeOf(cur)
    if (s.length) return s[0]!
  }
  return ''
}

describe('步骤流字号类', () => {
  test('中文界面：标题、工作说明、备注、等我说明、产出标题、按钮、工具行、标签全是 text-aux', async () => {
    await i18n.changeLanguage('zh-CN')
    mount()
    const probes: Element[] = [
      within(document.querySelector('[data-step-id="a"]') as HTMLElement).getByText('查邮件'),
      screen.getByText('正在读上周的数据'),
      screen.getByText('这一步比预期久'),
      screen.getByText('停在这里，等我回答'),
      screen.getByRole('button', { name: '去回答' }),
      screen.getByText('产出 · 周报'),
      screen.getByText('搜索「评审」').closest('p')!,
      screen.getByText('找到 3 封'),
      screen.getByText('邮件')
    ]
    for (const el of probes) expect(effectiveSize(el)).toBe('text-aux')
    // 工作说明行的最小高度跟着 20px 行高
    expect(
      document.querySelector('[data-work-text]')!.parentElement!.parentElement!.className
    ).toContain('min-h-5')
  })

  test('英文界面：保持原型的 text-meta / text-micro，行高最小 16px', async () => {
    await i18n.changeLanguage('en-US')
    mount()
    const a = document.querySelector('[data-step-id="a"]') as HTMLElement
    expect(effectiveSize(within(a).getByText('查邮件'))).toBe('text-meta')
    expect(effectiveSize(screen.getByText('正在读上周的数据'))).toBe('text-meta')
    expect(effectiveSize(screen.getByText('这一步比预期久'))).toBe('text-meta')
    expect(effectiveSize(screen.getByRole('button', { name: 'Answer' }))).toBe('text-meta')
    expect(effectiveSize(screen.getByText('找到 3 封'))).toBe('text-micro')
    expect(
      document.querySelector('[data-work-text]')!.parentElement!.parentElement!.className
    ).toContain('min-h-4')
    // 耗时是纯数字，任何语言都是 mono micro
    expect(screen.getByText('420 ms').className).toContain('font-mono')
    expect(screen.getByText('420 ms').className).toContain('text-micro')
  })

  test('SwapLine、OutputCard、MarkLabel 同样随语言换', async () => {
    const ui = (
      <SharedMotionContext.Provider value={env}>
        <SwapLine text="一句话" />
        <OutputCard output={{ id: 'o', kind: 'doc', title: '标题', meta: '说明' }} />
        <MarkLabel text="标签 22" size={22} />
        <MarkLabel text="标签 16" size={16} />
        <MarkLabel text="标签 32" size={32} />
      </SharedMotionContext.Provider>
    )
    await i18n.changeLanguage('zh-CN')
    const { unmount } = render(ui)
    expect(sizeOf(document.querySelector('[data-swap-line]')!)).toEqual(['text-aux'])
    expect(effectiveSize(screen.getByText('标题'))).toBe('text-aux')
    expect(effectiveSize(screen.getByText('说明'))).toBe('text-aux')
    expect(effectiveSize(screen.getByText('标签 22'))).toBe('text-aux')
    expect(effectiveSize(screen.getByText('标签 16'))).toBe('text-aux')
    expect(screen.getByText('标签 32').parentElement!.className).toContain('text-body')
    unmount()

    await i18n.changeLanguage('en-US')
    render(ui)
    expect(sizeOf(document.querySelector('[data-swap-line]')!)).toEqual(['text-meta'])
    expect(effectiveSize(screen.getByText('标题'))).toBe('text-meta')
    expect(effectiveSize(screen.getByText('说明'))).toBe('text-micro')
    expect(effectiveSize(screen.getByText('标签 22'))).toBe('text-meta')
    expect(effectiveSize(screen.getByText('标签 16'))).toBe('text-micro')
  })
})
