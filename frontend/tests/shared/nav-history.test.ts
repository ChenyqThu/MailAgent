// @vitest-environment happy-dom
//
// 前进后退的记录规则（state/nav-history.ts）。

import { beforeEach, describe, expect, test } from 'vitest'

import {
  __resetNavHistoryForTest,
  arriveByBrowser,
  beginReplay,
  canGoBack,
  canGoForward,
  dropHistoryItem,
  DWELL_MS,
  HISTORY_LIMIT,
  recordSnapshot,
  rememberHistoryScroll,
  renameHistoryItem,
  settleReplay,
  useNavHistory,
  type HistorySnapshot
} from '../../src/shared/state/nav-history'

const mail = (item: number | null, extra: Partial<HistorySnapshot> = {}): HistorySnapshot => ({
  place: 'mail',
  container: 'inbox',
  item,
  title: item === null ? null : `邮件 ${item}`,
  pathname: '/',
  search: { view: 'inbox' },
  view: null,
  ...extra
})
const today: HistorySnapshot = {
  place: 'today',
  container: '',
  item: null,
  title: null,
  pathname: '/today',
  search: {},
  view: 'decide'
}

let now = 0
/** 每条都停留够久。 */
const visit = (...snapshots: HistorySnapshot[]): void => {
  for (const snapshot of snapshots) recordSnapshot(snapshot, (now += DWELL_MS * 2))
}
const items = (): unknown[] => useNavHistory.getState().entries.map((e) => e.item ?? e.place)
const index = (): number => useNavHistory.getState().index
const back = (): void => {
  const target = index() - 1
  const entry = beginReplay(target, now)!
  settleReplay(entry, now)
}

beforeEach(() => {
  now = 0
  __resetNavHistoryForTest()
})

describe('记录', () => {
  test('换条目、换主菜单各记一条；同一处的筛选变化只更新当前条', () => {
    visit(today, mail(1), mail(1, { view: '未读' }), mail(2))
    expect(items()).toEqual(['today', 1, 2])
    expect(useNavHistory.getState().entries[1].view).toBe('未读')
    expect(canGoBack(useNavHistory.getState())).toBe(true)
    expect(canGoForward(useNavHistory.getState())).toBe(false)
  })

  test('名字还没读到时先空着，读到后补上，之后不会被空的盖掉', () => {
    visit(mail(1, { title: null }), mail(1), mail(1, { title: null }))
    expect(useNavHistory.getState().entries[0].title).toBe('邮件 1')
  })

  test('连着快速翻过去的只留最后停下的那条；换主菜单不受这条约束', () => {
    recordSnapshot(mail(1), 0)
    recordSnapshot(mail(2), 5000)
    recordSnapshot(mail(3), 5100)
    recordSnapshot(mail(4), 5200)
    recordSnapshot(today, 5300)
    expect(items()).toEqual([1, 4, 'today'])
  })

  test('快速翻走又翻回原来那条：不留下两条一样的', () => {
    recordSnapshot(mail(1), 0)
    recordSnapshot(mail(2), 5000)
    recordSnapshot(mail(1), 5100)
    expect(items()).toEqual([1])
    expect(index()).toBe(0)
  })

  test('进到一个主菜单时页面自动选中的条目，和进来这一步算一条', () => {
    visit(today, mail(null), mail(7, { auto: true }))
    expect(items()).toEqual(['today', 7])
  })

  test('退回去再去新的地方：后面的「前进」段没了', () => {
    visit(mail(1), mail(2), mail(3))
    back()
    back()
    visit(today)
    expect(items()).toEqual([1, 'today'])
    expect(canGoForward(useNavHistory.getState())).toBe(false)
  })

  test('只留最近的若干条', () => {
    visit(...Array.from({ length: HISTORY_LIMIT + 5 }, (_, i) => mail(i + 1)))
    expect(items()).toHaveLength(HISTORY_LIMIT)
    expect(items()[0]).toBe(6)
    expect(index()).toBe(HISTORY_LIMIT - 1)
  })
})

describe('回放', () => {
  test('到了那一页才移动位置，之后报上来的同一处不新增', () => {
    visit(today, mail(1))
    const entry = beginReplay(0, now)!
    expect(index()).toBe(1)
    settleReplay(entry, now)
    expect(index()).toBe(0)
    visit(today)
    expect(items()).toEqual(['today', 1])
    expect(canGoForward(useNavHistory.getState())).toBe(true)
  })

  test('没走成：先停在原处，位置不动；超时后这次跳转作废', () => {
    visit(today, mail(1))
    beginReplay(0, now)
    settleReplay(mail(1), now + 100)
    expect(index()).toBe(1)
    expect(useNavHistory.getState().replay).not.toBeNull()
    settleReplay(mail(1), now + 10_000)
    expect(index()).toBe(1)
    expect(useNavHistory.getState().replay).toBeNull()
    expect(useNavHistory.getState().restore).toBeNull()
  })

  test('半路去了别的主菜单：跳转作废，按新的一站记', () => {
    visit(today, mail(1))
    beginReplay(0, now)
    const settings = { ...today, place: 'settings', pathname: '/settings' } as const
    settleReplay(settings, now)
    visit(settings)
    expect(useNavHistory.getState().entries.map((e) => e.place)).toEqual([
      'today',
      'mail',
      'settings'
    ])
  })

  test('回到的条目已经打不开、页面换成了别的：替换这一条，前进段还在', () => {
    visit(mail(1), mail(2), today)
    back()
    visit(mail(null))
    expect(items()).toEqual([1, 'mail', 'today'])
    expect(index()).toBe(1)
  })

  test('浏览器自己的后退：移到那个方向上最近的同一页，找不到就不动', () => {
    visit(today, mail(1), mail(2))
    arriveByBrowser(-1, today)
    expect(index()).toBe(0)
    arriveByBrowser(-1, today)
    expect(index()).toBe(0)
  })
})

describe('条目变化', () => {
  test('删掉的条目从别的位置上去掉，两边一样就并成一条', () => {
    visit(today, mail(1), today, mail(2))
    dropHistoryItem('mail', 1)
    expect(items()).toEqual(['today', 2])
    expect(index()).toBe(1)
  })

  test('正停在被删的那条上：留个空位，由接着打开的那条顶替', () => {
    visit(today, mail(1))
    dropHistoryItem('mail', 1)
    expect(items()).toEqual(['today', 'mail'])
    visit(mail(3))
    expect(items()).toEqual(['today', 3])
  })

  test('条目换了编号，记录跟着换；离开时的滚动位置记在那一条上', () => {
    visit(mail(1), mail(2))
    renameHistoryItem('mail', 1, 9)
    rememberHistoryScroll('mail', 9, 420)
    expect(useNavHistory.getState().entries[0]).toMatchObject({ item: 9, scrollTop: 420 })
  })
})
