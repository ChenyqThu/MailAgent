import { vi } from 'vitest'

/** happy-dom 没有布局。给消息流定死高度：列表 viewport 高，每行 row 高。用完 vi.restoreAllMocks()。 */
export function stubStreamLayout({ viewport = 600, row = 60 } = {}): void {
  const isRow = (el: HTMLElement): boolean => el.dataset.teamsStreamRow !== undefined
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(viewport)
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
    this: HTMLElement
  ) {
    return isRow(this) ? row : 0
  })
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    return new DOMRect(0, 0, 400, isRow(this) ? row : 0)
  })
}
