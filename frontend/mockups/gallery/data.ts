// 编造的邮件和任务。人名和地址都是虚构的。

import type { StatusTextTone } from '@shared/components/ui/StatusText'

export interface Mail {
  id: string
  name: string
  email: string
  time: string
  subject: string
  preview: string
  priority: StatusTextTone
  priorityLabel: string
  action?: string
  unread?: boolean
}

export const MAILS: Mail[] = [
  {
    id: 'm1',
    name: '林越',
    email: 'lin.yue@example.com',
    time: '10:24',
    subject: '发布排期需要今天定下来',
    preview: '客户那边希望周四之前拿到最终版本，测试还差两项没跑完',
    priority: 'crit',
    priorityLabel: '紧急',
    action: '今天回复',
    unread: true
  },
  {
    id: 'm2',
    name: '周以宁',
    email: 'zhou.yining@example.com',
    time: '09:51',
    subject: '报价单第三版，请确认折扣条款',
    preview: '按上次会上说的改了第二页的阶梯价，其他没有动',
    priority: 'urg',
    priorityLabel: '较急',
    action: '确认条款',
    unread: true
  },
  {
    id: 'm3',
    name: 'Nora Whitfield',
    email: 'nora.whitfield@example.com',
    time: '昨天',
    subject: 'Notes from the onboarding interviews with the first twelve customers',
    preview: 'Three themes came up in almost every call. The first one is setup time',
    priority: 'impt',
    priorityLabel: '重要'
  },
  {
    id: 'm4',
    name: '何知远',
    email: 'zhiyuan.he@example.com',
    time: '昨天',
    subject: '下周的培训改到三号会议室',
    preview: '时间不变，还是周二下午两点',
    priority: 'norm',
    priorityLabel: '一般'
  },
  {
    id: 'm5',
    name: 'Release Notes',
    email: 'updates@example.com',
    time: '周五',
    subject: '本月更新：导出更快，日历支持拖动',
    preview: '这个月一共发布了四个版本',
    priority: 'low',
    priorityLabel: '低'
  }
]

export interface Task {
  id: string
  title: string
  source: string
  due?: string
  late?: boolean
  owner: { name: string; id: string }
  done?: boolean
}

export const TASKS: Array<{ group: string; tasks: Task[] }> = [
  {
    group: '今天',
    tasks: [
      {
        id: 't1',
        title: '回复林越，确认周四能不能发布',
        source: '发布排期需要今天定下来',
        due: '已过期 1 天',
        late: true,
        owner: { name: '陈一帆', id: 'yifan.chen@example.com' }
      },
      {
        id: 't2',
        title: '把没跑完的两项测试排进今晚',
        source: '发布小组的群聊',
        due: '18:00',
        owner: { name: '何知远', id: 'zhiyuan.he@example.com' }
      }
    ]
  },
  {
    group: '以后',
    tasks: [
      {
        id: 't3',
        title: '核对报价单里的折扣条款，特别是第二页的阶梯价和附件里的服务范围是否一致',
        source: '报价单第三版，请确认折扣条款',
        due: '周五',
        owner: { name: '周以宁', id: 'zhou.yining@example.com' }
      },
      {
        id: 't4',
        title: '整理访谈记录',
        source: 'Notes from the onboarding interviews',
        owner: { name: 'Nora Whitfield', id: 'nora.whitfield@example.com' }
      }
    ]
  },
  {
    group: '已完成',
    tasks: [
      {
        id: 't5',
        title: '订三号会议室',
        source: '下周的培训改到三号会议室',
        done: true,
        owner: { name: '陈一帆', id: 'yifan.chen@example.com' }
      }
    ]
  }
]
