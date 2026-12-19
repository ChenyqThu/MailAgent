// 「不抢焦点」演示用的假数据：正在看的队列、陆续到来的新内容。人名、事项名都来自 fixtures 里的虚构设定。

import { DECK_DECISIONS } from '../../fixtures'

export interface QueueRow {
  id: string
  text: string
  tag?: '新卡' | '新步骤' | '新消息'
}

/** 正在看的队列：沿用决策卡的问题，保证和别的场景口径一致 */
export const BASE_ROWS: readonly QueueRow[] = DECK_DECISIONS.slice(0, 10).map((d) => ({
  id: d.id,
  text: d.question
}))

/** 「正在看」的那一行：高亮它，演示里量它的位置 */
export const WATCHING_INDEX = 3

/** 陆续到来的新内容（循环使用） */
export const ARRIVALS: readonly Omit<QueueRow, 'id'>[] = [
  { tag: '新卡', text: '苏蔓追问方案文档放在哪个目录' },
  { tag: '新步骤', text: '「整理三版报价对比」读完了第二版' },
  { tag: '新消息', text: '韩亦舟确认了周五的现场勘查时间' },
  { tag: '新卡', text: '顾清和问合同第 7 条要不要加违约金上限' },
  { tag: '新步骤', text: '「准备周四评审」开始写议程' },
  { tag: '新消息', text: '陈书瑶说成本表明天上午能给' }
]

export const REPLY_DRAFT = '文档的最新版是 v3，我先发给苏蔓'
