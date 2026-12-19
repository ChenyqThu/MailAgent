// 晨间简报与补课（spec §6.6）。

import type { Briefing, CatchUp } from './types'

export const MORNING_BRIEFING: Briefing = {
  date: '周三 · 12 月 16 日',
  headline: '今天有三件事需要我',
  top: [
    {
      id: 'b1',
      matterId: 'm-store-net',
      title: '回复林若溪的采购细节',
      why: '北辰电子昨晚确认了交付排期，下周一要签采购单。',
      nextStep: '看一眼草稿，确认后发送',
      decisionId: 'dc-reply-lin'
    },
    {
      id: 'b2',
      matterId: 'm-q-review',
      title: '补齐周四评审的材料',
      why: '方案第 4 页缺门店流量数据，议程也还没写。',
      nextStep: '决定数据从哪里补',
      decisionId: 'dc-missing-data'
    },
    {
      id: 'b3',
      matterId: 'm-budget',
      title: '催陈书瑶交成本表',
      why: '预算初稿周五截止，成本表 12 天没有更新。',
      nextStep: '让助手发一封提醒',
      decisionId: 'dc-remind-budget'
    }
  ],
  // 等回答的决策卡数：和标题的「三件事」、top 的三条（各带一张卡）、简报条上的计数一致
  pendingDecisions: 3,
  meetings: [
    {
      id: 'mt1',
      time: '10:30',
      title: '门店网络升级 · 周会',
      prep: '上周遗留 2 项，北辰电子的排期已确认',
      state: 'ready',
      matterId: 'm-store-net'
    },
    {
      id: 'mt2',
      time: '15:00',
      title: '预算口径对一下',
      prep: '成本表还没到，助手准备了去年的分摊口径',
      state: 'preparing',
      matterId: 'm-budget'
    },
    {
      id: 'mt3',
      time: '17:30',
      title: '和顾清和过合同第 7 条',
      prep: '还没有材料',
      state: 'missing',
      matterId: 'm-contract'
    }
  ],
  yesterday: [
    { id: 'y1', text: '把华东区试点的三份设备签收单和清单核对完，没有差异', matterId: 'm-pilot' },
    { id: 'y2', text: '整理了北辰电子第二版报价和第一版的差异', matterId: 'm-store-net' },
    { id: 'y3', text: '起草了给王立衡的催办邮件，等我决定', matterId: 'm-contract' },
    { id: 'y4', text: '把苏蔓周报里的 4 个行动项加进了「华东区门店试点」', matterId: 'm-pilot' }
  ]
}

export const CATCH_UP: CatchUp = {
  away: '离开 2 小时 10 分钟',
  items: [
    {
      id: 'cu1',
      kind: 'decision',
      title: '苏蔓在群里要方案文档的最新版',
      detail: '助手找到了 v3，起草了回复，等我确认',
      matterId: 'm-q-review',
      minutesAgo: 8,
      decisionId: 'dc-teams-su'
    },
    {
      id: 'cu2',
      kind: 'message',
      title: '韩亦舟发了第三版报价',
      detail: '单价降了 4%，安装服务改为按门店计价',
      matterId: 'm-store-net',
      minutesAgo: 25,
      decisionId: 'dc-start-quote'
    },
    {
      id: 'cu3',
      kind: 'update',
      title: '王立衡回复了合同修订意见',
      detail: '同意违约金改为 5%，签署希望顺延到下周二',
      matterId: 'm-contract',
      minutesAgo: 70,
      decisionId: 'dc-review-contract'
    },
    {
      id: 'cu4',
      kind: 'done',
      title: '「准备周四的方案评审」已完成',
      detail: '5 步 · 3 分钟 · 3 份产出',
      matterId: 'm-q-review',
      minutesAgo: 95
    },
    {
      id: 'cu5',
      kind: 'decision',
      title: '三家试点门店的上线确认邮件已起草',
      detail: '三封草稿，等我批量发送',
      matterId: 'm-pilot',
      minutesAgo: 120,
      decisionId: 'dc-batch-pilot'
    }
  ]
}
