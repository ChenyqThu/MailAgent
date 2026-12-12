// @vitest-environment happy-dom
//
// 装技能第二步的审批卡：读不到已下载的技能包时，说清楚没法核对、只能拒绝；原始报错只在「复制详情」里。

import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { ToolCallMessagePartProps } from '@assistant-ui/react'

import i18n from '@shared/i18n'
import { SkillInstallConfirmCard } from '@shared/assistant/tools/generic/SkillInstallConfirmCard'

await i18n.changeLanguage('zh-CN')

function pendingProps(args: Record<string, unknown>): ToolCallMessagePartProps {
  return {
    type: 'tool-call',
    toolName: 'skill_install_confirm',
    toolCallId: 'tc-install',
    args,
    argsText: JSON.stringify(args),
    result: undefined,
    isError: undefined,
    status: { type: 'requires-action', reason: 'interrupt' },
    approval: { id: 'apr-1' },
    addResult: vi.fn(),
    resume: vi.fn(),
    respondToApproval: vi.fn()
  } as unknown as ToolCallMessagePartProps
}

beforeEach(() => {
  window.history.replaceState({}, '', '/?apiPort=8200')
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response('down', { status: 503 }))
  )
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

describe('SkillInstallConfirmCard — 读不到技能包', () => {
  test('说没法核对、只给拒绝；正文不出现原始状态码，可以复制详情', async () => {
    const props = pendingProps({ quarantine_id: 'q-1' })
    render(<SkillInstallConfirmCard {...props} />)
    expect(await screen.findByText(i18n.t('chat.skillInstallConfirmCard.factsError'))).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/E_HTTP_503|隔离区/)
    expect(screen.getByRole('button', { name: i18n.t('common.copyDetails') })).toBeTruthy()
    expect(screen.queryByText(i18n.t('chat.skillInstallConfirmCard.approve'))).toBeNull()
    fireEvent.click(screen.getByText(i18n.t('chat.skillInstallConfirmCard.reject')))
    expect(props.respondToApproval).toHaveBeenCalledWith({ approved: false })
  })

  test('没给出是哪个技能包：说明原因，不发请求', () => {
    render(<SkillInstallConfirmCard {...pendingProps({})} />)
    expect(screen.getByText(i18n.t('chat.skillInstallConfirmCard.missingQid'))).toBeTruthy()
    expect(document.body.textContent).not.toMatch(/隔离区/)
    expect(fetch).not.toHaveBeenCalled()
  })
})
