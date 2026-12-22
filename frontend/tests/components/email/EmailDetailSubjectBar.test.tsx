// @vitest-environment happy-dom
//
// 邮件头部：主题条滚动后收成一行、翻译出错的提示条，以及「更多属性」。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

import i18n from '@shared/i18n'
import {
  EmailDetailMetaGrid,
  EmailDetailSubjectBar
} from '@shared/components/email/detail/EmailDetailHeader'

await i18n.changeLanguage('zh-CN')
afterEach(cleanup)

type BarProps = React.ComponentProps<typeof EmailDetailSubjectBar>

/** 主题条放在它真实的位置：滚动容器的第一个子元素。 */
function Pane(props: Partial<BarProps>): React.ReactElement {
  return (
    <div data-testid="scroller">
      <EmailDetailSubjectBar
        subject="Quarterly update"
        langIsEn
        translateError={null}
        onRetryTranslate={vi.fn()}
        onDismissTranslateError={vi.fn()}
        {...props}
      />
    </div>
  )
}

describe('翻译出错', () => {
  test('主题下面写清原因，只有一个「重试」；没有翻译入口', () => {
    const onRetryTranslate = vi.fn()
    render(
      <Pane translateError={{ code: 'E_UPSTREAM', message: '502' }} {...{ onRetryTranslate }} />
    )
    expect(screen.getByText('翻译失败。AI 服务没有返回译文，请稍后重试。')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(onRetryTranslate).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('button', { name: /翻译|原文|译文/ })).toBeNull()
  })

  test('译文没写进缓存：提示条是提醒，不是失败样式', () => {
    render(<Pane translateError={{ code: 'E_CACHE_WRITE_FAILED', message: 'disk full' }} />)
    const banner = screen.getByText(/写入缓存失败/).closest('div.mt-2') as HTMLElement
    expect(banner.innerHTML).not.toContain('text-fail')
  })
})

describe('主题收成一行', () => {
  const LINE = 28
  /** happy-dom 不排版：完整主题占 lines 行，收起后占一行。 */
  function layout(lines: number): void {
    document.head.innerHTML = `<style>.text-subj { line-height: ${LINE}px }</style>`
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      const height = this.closest('[data-collapsed]') ? LINE : LINE * lines
      return { height, width: 600, top: 0, left: 0, right: 600, bottom: height } as DOMRect
    })
  }
  const scrollTo = (top: number): void => {
    const scroller = screen.getByTestId('scroller')
    scroller.scrollTop = top
    fireEvent.scroll(scroller)
  }
  const strip = (): HTMLElement => screen.getByTestId('scroller').firstElementChild as HTMLElement
  const collapsed = (): boolean => strip().hasAttribute('data-collapsed')
  afterEach(() => {
    vi.restoreAllMocks()
    document.head.innerHTML = ''
  })

  test('滚过多出来的高度才收，少掉的高度原样补成外边距；回到顶部才展开', () => {
    layout(3)
    render(<Pane />)
    scrollTo(55)
    expect(collapsed()).toBe(false)
    scrollTo(56)
    expect(collapsed()).toBe(true)
    // 三行收成一行，少 56px，补 56px：正文不动，也不会反过来改变滚动范围。
    expect(strip().style.marginBottom).toBe('56px')
    scrollTo(20)
    expect(collapsed()).toBe(true)
    scrollTo(0)
    expect(collapsed()).toBe(false)
    expect(strip().style.marginBottom).toBe('')
  })

  test('收起后悬停看得到全文，展开时不出提示', () => {
    vi.useFakeTimers()
    layout(2)
    render(<Pane subject="一个很长的主题" />)
    const hover = (): void => {
      fireEvent.mouseLeave(screen.getByRole('heading'))
      fireEvent.mouseEnter(screen.getByRole('heading'))
      act(() => void vi.advanceTimersByTime(500))
    }
    hover()
    expect(screen.queryByRole('tooltip')).toBeNull()
    scrollTo(100)
    hover()
    expect(screen.getByRole('tooltip').textContent).toBe('一个很长的主题')
    vi.useRealTimers()
  })

  test('一行放得下的主题怎么滚都没有变化', () => {
    layout(1)
    render(<Pane />)
    scrollTo(500)
    expect(collapsed()).toBe(false)
    expect(strip().style.marginBottom).toBe('')
  })

  test('滚着的时候换了一封：按新主题重新算', () => {
    layout(3)
    const { rerender } = render(<Pane />)
    scrollTo(300)
    expect(collapsed()).toBe(true)
    vi.restoreAllMocks()
    layout(1)
    rerender(<Pane subject="Short" />)
    expect(collapsed()).toBe(false)
    expect(strip().style.marginBottom).toBe('')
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

  test('「更多属性」在时间那一行末尾，展开的内容在下面', () => {
    render(
      <EmailDetailMetaGrid
        email={
          {
            internal_id: 42,
            sender: 'a@example.com',
            date_received: '2026-03-17T10:00:00+00:00',
            mailbox: 'INBOX'
          } as unknown as React.ComponentProps<typeof EmailDetailMetaGrid>['email']
        }
        contactsEnabled={false}
        resolvedContacts={undefined}
      />
    )
    const more = screen.getByRole('button', { name: '更多属性 · 2' })
    expect(more.parentElement?.textContent).toMatch(/2026.*更多属性/)
    const region = document.getElementById(more.getAttribute('aria-controls')!)!
    expect(region.hasAttribute('inert')).toBe(true)
    fireEvent.click(more)
    expect(more.getAttribute('aria-expanded')).toBe('true')
    expect(region.hasAttribute('inert')).toBe(false)
    expect(more.compareDocumentPosition(region)).toBe(Node.DOCUMENT_POSITION_FOLLOWING)
  })
})
