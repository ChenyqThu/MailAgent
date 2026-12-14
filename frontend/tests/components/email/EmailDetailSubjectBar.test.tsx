// @vitest-environment happy-dom
//
// 译文拿到了、只是没写进缓存：主题栏和工具栏说同一件事——译文正在显示，按钮是「显示原文」，
// 不再出现「一键翻译」入口；头部提示条是提醒，不是红色的失败。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

import i18n from '@shared/i18n'
import {
  EmailDetailMetaGrid,
  EmailDetailSubjectBar
} from '@shared/components/email/detail/EmailDetailHeader'

await i18n.changeLanguage('zh-CN')
afterEach(cleanup)

function bar(overrides: Partial<React.ComponentProps<typeof EmailDetailSubjectBar>> = {}) {
  return (
    <EmailDetailSubjectBar
      subject="Quarterly update"
      langIsEn
      isTranslating={false}
      hasTranslation={false}
      showTranslation={false}
      translateError={null}
      onStartTranslate={vi.fn()}
      onToggleTranslation={vi.fn()}
      onRetranslate={vi.fn()}
      onDismissTranslateError={vi.fn()}
      {...overrides}
    />
  )
}

describe('EmailDetailSubjectBar', () => {
  test('译文临时显示、缓存没写进去：不再给「一键翻译」，提示条不是失败样式', () => {
    render(
      bar({
        hasTranslation: true,
        showTranslation: true,
        translateError: { code: 'E_CACHE_WRITE_FAILED', message: 'disk full' }
      })
    )
    expect(screen.queryByText('一键翻译此邮件为中文')).toBeNull()
    expect(screen.getByRole('button', { name: '显示原文' })).toBeTruthy()
    const banner = screen.getByText(/写入缓存失败/).closest('div.mt-2') as HTMLElement
    expect(banner.className).not.toContain('text-fail')
  })

  test('没有译文时照常给「一键翻译」', () => {
    render(bar())
    expect(screen.getByText('一键翻译此邮件为中文')).toBeTruthy()
  })
})

describe('EmailDetailMetaGrid 更多属性', () => {
  test('字段名走界面语言，不露英文和数据库字段名', () => {
    render(
      <EmailDetailMetaGrid
        email={
          {
            internal_id: 42,
            subject: 'x',
            sender: 'a@example.com',
            sender_name: 'A',
            to_addr: 'b@example.com',
            cc_addr: null,
            date_received: null,
            mailbox: 'INBOX',
            message_id: '<m@example.com>',
            notion_url: 'https://notion.so/p'
          } as unknown as React.ComponentProps<typeof EmailDetailMetaGrid>['email']
        }
        contactsEnabled={false}
        resolvedContacts={undefined}
      />
    )
    for (const label of ['所在文件夹', '本地编号', '邮件 ID（Message-ID）', 'Notion 页面']) {
      expect(screen.getByText(label)).toBeTruthy()
    }
    expect(screen.queryByText('internal_id')).toBeNull()
    expect(screen.queryByText('Mailbox')).toBeNull()
  })
})
