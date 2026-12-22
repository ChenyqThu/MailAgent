// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { I18nextProvider } from 'react-i18next'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import i18n from '@shared/i18n'
import type { TeamsOutboundItemDto } from '@shared/api/teams'
import { TeamsOutboundItem } from '@shared/components/teams/TeamsOutboundItem'
import { describeTeamsSendError } from '@shared/components/teams/teamsSendErrors'

const outbound = (over: Partial<TeamsOutboundItemDto>): TeamsOutboundItemDto =>
  ({
    outboundId: 'out-1',
    conversationId: '19:room@thread.v2',
    status: 'failed',
    origin: 'user',
    bodyMarkdown: 'hello',
    createdAtMs: 1_768_919_400_000,
    updatedAtMs: 1_768_919_400_000,
    approvedAtMs: null,
    sendAtMs: null,
    quotedMessageId: null,
    replyRootId: null,
    mentions: [],
    attachments: [],
    errorCode: null,
    errorMessage: null,
    ...over
  }) as TeamsOutboundItemDto

function show(over: Partial<TeamsOutboundItemDto>): void {
  render(
    <I18nextProvider i18n={i18n}>
      <TeamsOutboundItem
        outbound={outbound(over)}
        nowMs={0}
        onRetry={() => {}}
        onDiscard={() => {}}
      />
    </I18nextProvider>
  )
}

const badge = (): string => screen.getByTestId('teams-outbound-status-badge').textContent ?? ''
const reason = (): string => screen.getByTestId('teams-outbound-error').textContent ?? ''

describe('failed Teams messages', () => {
  const writeText = vi.fn<(text: string) => Promise<void>>()
  beforeEach(async () => {
    await i18n.changeLanguage('zh-CN')
    writeText.mockReset().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
  })
  afterEach(() => {
    cleanup()
    vi.unstubAllGlobals()
  })

  test.each([
    ['REAUTH_REQUIRED', '重新登录'],
    ['FORBIDDEN', '拒绝'],
    ['THROTTLED', '等几分钟'],
    ['SYNC_PAUSED', '恢复同步'],
    ['NETWORK_ERROR', '检查网络'],
    ['INVALID_INPUT', '修改'],
    ['E_ACCOUNT_CHANGED', '账号'],
    ['E_INVALID_ATTACHMENT_STAGE', '重新添加附件'],
    ['E_CONVERSATION_INITIALIZED_RETRY_REQUIRED', '单聊']
  ])('%s 写成一句话，错误码只在复制详情里', async (errorCode, says) => {
    show({ errorCode, errorMessage: 'raw backend text' })
    expect(reason()).toContain(says)
    expect(reason()).not.toContain(errorCode)
    expect(reason()).not.toContain('raw backend text')

    fireEvent.click(screen.getByRole('button', { name: '复制详情' }))
    await screen.findByText('已复制')
    expect(writeText.mock.calls[0][0]).toContain(errorCode)
    expect(writeText.mock.calls[0][0]).toContain('raw backend text')
    expect(screen.getByTestId('teams-outbound-retry-btn')).toBeTruthy()
    expect(screen.getByTestId('teams-outbound-discard-btn')).toBeTruthy()
  })

  test('认不出的错误先让人去 Teams 里核对', () => {
    show({ errorCode: 'E_SOMETHING_NEW', errorMessage: 'boom' })
    expect(reason()).toContain('先到 Teams 里看看')
    expect(reason()).not.toContain('E_SOMETHING_NEW')
  })

  test('没能确认结果的不写成发送失败', () => {
    show({ errorCode: 'E_SEND_RESULT_UNKNOWN', errorMessage: 'never confirmed' })
    expect(badge()).toBe('没能确认是否发出')
    expect(reason()).toContain('先到 Teams 里看看')
  })

  test('还在确认时没有重试，也没有失败原因', () => {
    show({ status: 'unknown', errorCode: 'TIMEOUT', errorMessage: 'timed out' })
    expect(badge()).not.toContain('失败')
    expect(screen.queryByTestId('teams-outbound-error')).toBeNull()
    expect(screen.queryByTestId('teams-outbound-retry-btn')).toBeNull()
  })

  test('同步暂停时点发送，说的是恢复同步，不是后台出错', () => {
    const paused = Object.assign(new Error('Teams sync is paused'), {
      code: 'E_INVALID_STATE',
      httpStatus: 503
    })
    expect(describeTeamsSendError(paused, i18n.t).message).toContain('恢复同步')
    const duplicate = Object.assign(new Error('identical message'), {
      code: 'E_DUPLICATE_CONTENT',
      httpStatus: 409
    })
    expect(describeTeamsSendError(duplicate, i18n.t).message).toContain('一模一样')
  })
})
