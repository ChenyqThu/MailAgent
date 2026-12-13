// @vitest-environment happy-dom
//
// 读取态四分落到界面上：读取中、没读出来、内容可能过期都不显示空态；列表脚注在数量不可知
// 时不出现，下一页没读出来时不把部分说成全部。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'

import i18n from '@shared/i18n'
import { ListCoverage } from '@shared/components/feedback/ListCoverage'
import { QueryBoundary } from '@shared/components/feedback/QueryBoundary'
import type { QueryView } from '@shared/hooks/useQueryView'

await i18n.changeLanguage('zh-CN')

afterEach(() => {
  cleanup()
})

function renderBoundary(view: QueryView<string[]>, pending?: React.ReactNode): void {
  render(
    <QueryBoundary
      view={view}
      errorTitle="没能读取联系人"
      empty={<p>还没有联系人</p>}
      pending={pending}
    >
      {(rows) => (
        <ul>
          {rows.map((row) => (
            <li key={row}>{row}</li>
          ))}
        </ul>
      )}
    </QueryBoundary>
  )
}

describe('QueryBoundary', () => {
  test('读取中：不显示空态，也不渲染内容', () => {
    renderBoundary({ status: 'pending' }, <p>正在读取…</p>)
    expect(screen.getByText('正在读取…')).toBeTruthy()
    expect(screen.queryByText('还没有联系人')).toBeNull()
    expect(screen.queryByRole('list')).toBeNull()
  })

  test('读取中没给占位时用骨架', () => {
    const { container } = render(
      <QueryBoundary<string[]> view={{ status: 'pending' }} errorTitle="x" empty={<p>空</p>}>
        {() => <p>内容</p>}
      </QueryBoundary>
    )
    expect(container.querySelector('.animate-pulse')).not.toBeNull()
    expect(screen.queryByText('空')).toBeNull()
  })

  test('没读出来：说明原因，给「重新加载」，不显示空态', () => {
    const retry = vi.fn()
    renderBoundary({
      status: 'error',
      error: Object.assign(new Error('ECONNREFUSED'), { code: 'E_NETWORK' }),
      retry,
      retrying: false
    })
    expect(screen.getByText('没能读取联系人')).toBeTruthy()
    expect(screen.getByText(i18n.t('errors.network'))).toBeTruthy()
    expect(screen.queryByText('还没有联系人')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    expect(retry).toHaveBeenCalledTimes(1)
  })

  test('正在重新加载时按钮不能再点', () => {
    renderBoundary({ status: 'error', error: new Error('x'), retry: () => {}, retrying: true })
    expect(screen.getByRole('button', { name: '重新加载' }).hasAttribute('disabled')).toBe(true)
  })

  test('内容可能过期：保留内容，上方说明，并能再读一次', () => {
    const retry = vi.fn()
    renderBoundary({
      status: 'stale',
      data: ['李雷'],
      error: new Error('offline'),
      updatedAt: new Date(2026, 11, 9, 9, 5).getTime(),
      retry
    })
    expect(screen.getByText('李雷')).toBeTruthy()
    const notice = screen.getByRole('status')
    expect(notice.textContent).toContain('刷新失败')
    // 再读一次数据叫「重新加载」，和没读出来时同一个词。
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    expect(retry).toHaveBeenCalledTimes(1)
    expect(screen.queryByText('还没有联系人')).toBeNull()
  })

  test('确认读到是空才显示空态；有内容时渲染内容', () => {
    renderBoundary({ status: 'empty', data: [] })
    expect(screen.getByText('还没有联系人')).toBeTruthy()
    cleanup()
    renderBoundary({ status: 'ready', data: ['李雷', '韩梅梅'] })
    expect(screen.getAllByRole('listitem')).toHaveLength(2)
    expect(screen.queryByText('还没有联系人')).toBeNull()
  })
})

const unit = (n: number): string => `${n} 封`
const ready: QueryView<string[]> = { status: 'ready', data: ['a'] }

describe('ListCoverage', () => {
  test('全部显示了：「共 N 封」', () => {
    render(<ListCoverage view={ready} shown={12} hasMore={false} unitLabel={unit} />)
    expect(screen.getByText('共 12 封')).toBeTruthy()
  })

  test('还有更多：写明只是前 N 个，有总数时一并写出，能点「显示更多」', () => {
    const onMore = vi.fn()
    render(
      <ListCoverage view={ready} shown={20} total={132} hasMore unitLabel={unit} onMore={onMore} />
    )
    expect(screen.getByText('显示前 20 封，共 132 封')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '显示更多' }))
    expect(onMore).toHaveBeenCalledTimes(1)
    cleanup()
    render(<ListCoverage view={ready} shown={20} hasMore unitLabel={unit} />)
    expect(screen.getByText('显示前 20 封')).toBeTruthy()
    expect(screen.queryByRole('button')).toBeNull()
  })

  test('正在加载下一页：按钮转圈，再点不重复触发', () => {
    const onMore = vi.fn()
    render(
      <ListCoverage view={ready} shown={20} hasMore unitLabel={unit} onMore={onMore} loadingMore />
    )
    const button = screen.getByRole('button')
    expect(button.getAttribute('aria-busy')).toBe('true')
    fireEvent.click(button)
    expect(onMore).not.toHaveBeenCalled()
  })

  test('下一页没读出来：说明计数只覆盖已加载的，带原因和「重新加载」', () => {
    const onRetryMore = vi.fn()
    render(
      <ListCoverage
        view={ready}
        shown={20}
        total={132}
        hasMore
        unitLabel={unit}
        moreError={Object.assign(new Error('ECONNREFUSED'), { code: 'E_NETWORK' })}
        onRetryMore={onRetryMore}
      />
    )
    const alert = screen.getByRole('alert')
    expect(alert.textContent).toContain('没能加载剩余的，计数只覆盖已加载的 20 封')
    expect(alert.textContent).toContain(i18n.t('errors.network'))
    expect(alert.textContent).not.toContain('共 132')
    fireEvent.click(screen.getByRole('button', { name: '重新加载' }))
    expect(onRetryMore).toHaveBeenCalledTimes(1)
  })

  test('读取中、没读出来、读到是空：这一行不出现', () => {
    const views: QueryView<string[]>[] = [
      { status: 'pending' },
      { status: 'error', error: new Error('x'), retry: () => {}, retrying: false },
      { status: 'empty', data: [] }
    ]
    for (const view of views) {
      const { container } = render(
        <ListCoverage view={view} shown={0} hasMore={false} unitLabel={unit} />
      )
      expect(container.textContent).toBe('')
      cleanup()
    }
  })

  test('内容可能过期时仍按手里的内容计数', () => {
    render(
      <ListCoverage
        view={{
          status: 'stale',
          data: ['a'],
          error: new Error('x'),
          updatedAt: 1,
          retry: () => {}
        }}
        shown={3}
        hasMore={false}
        unitLabel={unit}
      />
    )
    expect(screen.getByText('共 3 封')).toBeTruthy()
  })

  test('英文界面', async () => {
    await i18n.changeLanguage('en-US')
    try {
      render(
        <ListCoverage
          view={ready}
          shown={20}
          total={132}
          hasMore
          unitLabel={(n) => `${n} emails`}
        />
      )
      expect(screen.getByText('Showing the first 20 emails (132 emails in total)')).toBeTruthy()
    } finally {
      await i18n.changeLanguage('zh-CN')
    }
  })
})
