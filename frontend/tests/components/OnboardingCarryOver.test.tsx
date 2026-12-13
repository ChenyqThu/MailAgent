// @vitest-environment happy-dom
//
// 前面步骤的结果带到后面：Notion 有没有连接、AI 模型是否已保存、已有配置还缺什么。
// 步骤组件换成按钮，只测 OnboardingRoot 传给它们的内容。

import { afterEach, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

vi.mock('../../src/electron/renderer/onboarding/ipc', () => ({
  status: vi.fn(async () => ({ state: 'config-incomplete', missing: ['USER_EMAIL'] })),
  detectLegacy: vi.fn(async () => ({ found: false })),
  llmProviderStatus: vi.fn(async () => ({ enabled: true }))
}))
vi.mock('../../src/electron/renderer/onboarding/branches', () => ({
  LegacyFlow: () => null,
  HalfFlow: () => null,
  DBCorruptScreen: () => null,
  RollbackScreen: () => null
}))

type Props = Record<string, unknown> & { onNext?: (arg?: unknown) => void; onSaved?: () => void }
const seen = vi.hoisted(() => ({ props: {} as Record<string, Record<string, unknown>> }))
vi.mock('../../src/electron/renderer/onboarding/steps', () => {
  const stub =
    (name: string, nextArg?: unknown) =>
    (props: Props): React.JSX.Element => {
      seen.props[name] = props
      return (
        <>
          <h1>{name}</h1>
          <button type="button" onClick={() => props.onNext?.(nextArg)}>
            next
          </button>
          <button type="button" onClick={() => props.onSaved?.()}>
            saved
          </button>
        </>
      )
    }
  return {
    StepWelcome: stub('welcome'),
    StepFDA: stub('fda'),
    StepBackend: stub('backend'),
    StepConfig: stub('config', true),
    StepFolders: stub('folders'),
    StepSync: stub('sync'),
    StepAiModel: stub('ai'),
    StepPlugins: stub('plugins'),
    StepDone: stub('done'),
    buildCompleteConfig: vi.fn()
  }
})

const OnboardingRoot = (await import('../../src/electron/renderer/onboarding/OnboardingRoot'))
  .default

afterEach(cleanup)

const click = (name: string): Promise<void> =>
  act(async () => void fireEvent.click(screen.getByRole('button', { name })))

test('缺项、Notion 状态和 AI 配置都传到后面的步骤', async () => {
  render(<OnboardingRoot />)
  await act(async () => {})
  expect(seen.props.welcome).toMatchObject({ missing: ['USER_EMAIL'], eyebrow: '第 1 步 · 欢迎' })

  for (let i = 0; i < 4; i++) await click('next')
  expect(seen.props.sync).toMatchObject({ notionConnected: true, eyebrow: '第 5 步 · 下载邮件' })

  await click('next')
  expect(seen.props.ai).toMatchObject({ saved: false })
  await click('saved')
  expect(seen.props.ai).toMatchObject({ saved: true })

  await click('next')
  expect(seen.props.plugins).toMatchObject({
    plugins: { llm: true },
    aiConfigured: true,
    notionConnected: true
  })
  await click('next')
  expect(seen.props.done).toMatchObject({
    plugins: { llm: true },
    aiConfigured: true,
    notionConnected: true
  })
})

test('先选邮件源再检查环境，检查步拿到选好的邮件源', async () => {
  render(<OnboardingRoot />)
  await act(async () => {})
  const rail = (): string[] =>
    Array.from(document.querySelectorAll('.step-rail .lbl')).map((el) => el.textContent ?? '')
  // 步骤名和那一步的标题用同一个说法。
  expect(rail().slice(0, 4)).toEqual(['欢迎', '选择邮件源', '检查运行环境', '连接 Notion 与邮箱'])
  expect(rail()).toContain('按需开启功能')
  await click('next')
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('backend')
  await click('next')
  expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('fda')
  expect(seen.props.fda).toMatchObject({ backend: 'applescript', eyebrow: '第 3 步 · 检查运行环境' })
})
