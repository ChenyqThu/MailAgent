// @vitest-environment happy-dom
//
// ⌘K 命中行的「打开」提示和事项命中字段标签：中文界面不用 11px 等宽字（发糊），英文界面保持等宽。

import { afterEach, describe, expect, test, vi } from 'vitest'
import { cleanup, render, screen } from '@testing-library/react'

import type { Matter } from '@shared/api/types/matter'
import i18n from '@shared/i18n'
import { LibraryHitRow } from '@shared/components/command/LibraryHitRow'
import { MatterHitRow } from '@shared/components/command/MatterHitRow'
import { PersonHitRow } from '@shared/components/command/PersonHitRow'
import { EmailHitRow } from '@shared/components/command/EmailHitRow'

afterEach(cleanup)

const common = {
  flatIdx: 0,
  selected: true,
  setHighlight: vi.fn(),
  queryTerms: [],
  onActivate: vi.fn()
}

const matter = {
  id: 1,
  public_id: 'MAT-0042',
  title: 'Vendor launch',
  status: 'active',
  matched_fields: ['notes'],
  snippets: { notes: '合同' }
} as unknown as Matter

function renderAll(): void {
  render(
    <ul>
      <MatterHitRow matter={matter} {...common} />
      <PersonHitRow
        contact={{ id: 1, display_name: 'Li', primary_email: 'li@x.com' } as never}
        {...common}
      />
      <LibraryHitRow hit={{ filename: 'a.md', path: 'a.md', snippet: '' } as never} {...common} />
      <EmailHitRow
        hit={{ internal_id: 1, sender: 'a@x.com', subject: 's', date_received: null } as never}
        {...common}
      />
    </ul>
  )
}

/** 文字所在元素或它的祖先带等宽字。 */
const inMono = (el: HTMLElement): boolean => el.closest('.font-mono') !== null

describe('⌘K 命中行的中文提示', () => {
  test('中文界面：「打开」和字段标签都不用等宽字', async () => {
    await i18n.changeLanguage('zh-CN')
    renderAll()
    const hints = screen.getAllByText('打开')
    expect(hints).toHaveLength(4)
    expect(hints.filter(inMono)).toEqual([])
    expect(inMono(screen.getByText('备注'))).toBe(false)
  })

  test('英文界面：保持等宽', async () => {
    await i18n.changeLanguage('en-US')
    renderAll()
    const hints = screen.getAllByText('open')
    expect(hints).toHaveLength(4)
    expect(hints.every(inMono)).toBe(true)
  })
})
