// @vitest-environment happy-dom
//
// 引导向导用键盘推进：回车提交、换步后焦点移到标题、步骤条只能在配置提交之前往回跳。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'

import {
  Field,
  StepRail,
  Toggle,
  WizFooter
} from '../../src/electron/renderer/onboarding/components'
import type { BackendKind } from '../../src/electron/renderer/onboarding/ipc'

vi.mock('../../src/electron/renderer/onboarding/ipc', () => ({
  status: vi.fn(async () => ({ state: 'new' })),
  detectLegacy: vi.fn(async () => ({ found: false })),
  llmProviderStatus: vi.fn(async () => ({ enabled: false }))
}))
vi.mock('../../src/electron/renderer/onboarding/branches', () => ({
  LegacyFlow: () => null,
  HalfFlow: () => null,
  DBCorruptScreen: () => null,
  RollbackScreen: () => null
}))
vi.mock('../../src/electron/renderer/onboarding/steps', async () => {
  const { StepBackend } = await import('../../src/electron/renderer/onboarding/wizard/StepBackend')
  const stub =
    (name: string) =>
    (props: { onNext?: () => void }): React.JSX.Element => (
      <>
        <h1>{name}</h1>
        <button type="button" onClick={props.onNext}>{`${name}-next`}</button>
      </>
    )
  return {
    StepWelcome: stub('welcome'),
    StepFDA: stub('fda'),
    StepBackend,
    StepConfig: stub('config'),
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
const { StepBackend } = await import('../../src/electron/renderer/onboarding/wizard/StepBackend')

afterEach(cleanup)

const click = (name: string): Promise<void> =>
  act(async () => void fireEvent.click(screen.getByRole('button', { name })))
const railButtons = (): number => document.querySelectorAll('button.step-item').length

describe('主按钮是表单的默认按钮', () => {
  function Step({
    disabled,
    onNext
  }: {
    disabled: boolean
    onNext: () => void
  }): React.JSX.Element {
    return (
      <form onSubmit={(e) => e.preventDefault()}>
        <WizFooter onBack={() => {}} onNext={onNext} nextDisabled={disabled} nextLabel="下一步" />
      </form>
    )
  }
  test('只有它是提交按钮，上一步不是', () => {
    render(<Step disabled={false} onNext={() => {}} />)
    const types = screen.getAllByRole('button').map((b) => (b as HTMLButtonElement).type)
    expect(types).toEqual(['button', 'submit'])
  })
  test('点一次只推进一步', () => {
    const onNext = vi.fn()
    render(<Step disabled={false} onNext={onNext} />)
    fireEvent.click(screen.getByRole('button', { name: /下一步/ }))
    expect(onNext).toHaveBeenCalledTimes(1)
  })
})

describe('OnboardingRoot', () => {
  test('换步后焦点在新标题上；已完成的步骤能点回去，配置提交后不能', async () => {
    render(<OnboardingRoot />)
    await act(async () => {})
    expect(railButtons()).toBe(0)
    const submitBackend = (): Promise<void> =>
      act(async () => void fireEvent.click(document.querySelector('[type="submit"]') as Element))
    await click('welcome-next')
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: '选择邮件源' }))
    await submitBackend()
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'fda' }))
    expect(railButtons()).toBe(2)

    await act(async () => void fireEvent.click(document.querySelectorAll('button.step-item')[0]))
    expect(screen.getByRole('heading', { name: 'welcome' })).toBe(document.activeElement)

    await click('welcome-next')
    await submitBackend()
    await click('fda-next')
    expect(railButtons()).toBe(3)
    await click('config-next')
    expect(railButtons()).toBe(0)
  })
})

describe('StepBackend 单选卡片', () => {
  test('方向键换选并移动焦点，Tab 只停在选中的那张', () => {
    function Harness(): React.JSX.Element {
      const [backend, setBackend] = useState<BackendKind>('applescript')
      return (
        <StepBackend
          backend={backend}
          setBackend={setBackend}
          davAck={false}
          setDavAck={() => {}}
          comAck={false}
          setComAck={() => {}}
          onNext={() => {}}
          onBack={() => {}}
          eyebrow="第 2 步 · 选择邮件源"
        />
      )
    }
    render(<Harness />)
    const radios = (): HTMLElement[] => screen.getAllByRole('radio')
    expect(screen.getByRole('radiogroup').getAttribute('aria-label')).toBe('邮件源')
    const checked = (): (string | null)[] => radios().map((r) => r.getAttribute('aria-checked'))
    expect(checked()).toEqual(['true', 'false'])
    fireEvent.keyDown(radios()[0], { key: 'ArrowDown' })
    expect(checked()).toEqual(['false', 'true'])
    expect(document.activeElement).toBe(radios()[1])
    expect(radios().map((r) => r.tabIndex)).toEqual([-1, 0])
  })
})

describe('名称', () => {
  test('字段标题关联到输入框；开关有名称；步骤条没传 onSelect 时不可点', () => {
    render(
      <>
        <Field label="邮箱">
          <input />
        </Field>
        <Toggle aria-label="日历同步" on={false} onChange={() => {}} />
        <StepRail
          steps={[
            { key: 'a', label: '甲' },
            { key: 'b', label: '乙' }
          ]}
          current={1}
        />
      </>
    )
    expect(screen.getByLabelText('邮箱').tagName).toBe('INPUT')
    expect(screen.getByRole('switch', { name: '日历同步' })).toBeTruthy()
    expect(railButtons()).toBe(0)
  })
})
