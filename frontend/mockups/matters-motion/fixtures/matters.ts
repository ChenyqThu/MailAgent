// 一个真实工作日里的人和事项。时间设定：周三上午，周四下午有「季度方案评审」。

import type { Matter, Person } from './types'

export const PEOPLE: readonly Person[] = [
  { id: 'p-zhou', name: '周明远', role: '产品负责人', org: '本部门', external: false },
  { id: 'p-shen', name: '沈嘉禾', role: '网络架构师', org: '本部门', external: false },
  { id: 'p-su', name: '苏蔓', role: '运营经理', org: '本部门', external: false },
  { id: 'p-chen', name: '陈书瑶', role: '财务分析', org: '财务部', external: false },
  { id: 'p-gu', name: '顾清和', role: '法务', org: '法务部', external: false },
  { id: 'p-lin', name: '林若溪', role: '采购经理', org: '北辰电子', external: true },
  { id: 'p-han', name: '韩亦舟', role: '技术总监', org: '北辰电子', external: true },
  { id: 'p-wang', name: '王立衡', role: '实施工程师', org: '青禾科技', external: true },
  { id: 'p-fang', name: '方语桐', role: '华东区门店店长', org: '静安门店', external: false },
  { id: 'p-qiao', name: '乔子默', role: '华东区门店店长', org: '徐汇门店', external: false },
  { id: 'p-ye', name: '叶知秋', role: '华东区门店店长', org: '浦东门店', external: false }
]

export const MATTERS: readonly Matter[] = [
  {
    id: 'm-store-net',
    title: '门店网络升级',
    status: '北辰电子昨晚回信确认了交付排期，等我们回复采购细节。',
    priority: 'high',
    people: ['p-lin', 'p-han', 'p-shen'],
    due: '下周一签采购单'
  },
  {
    id: 'm-q-review',
    title: '季度方案评审',
    status: '周四 14:00 评审，材料还差看板数据和议程。',
    priority: 'high',
    people: ['p-zhou', 'p-su', 'p-shen'],
    due: '周四 14:00'
  },
  {
    id: 'm-contract',
    title: '供应商合同续签',
    status: '青禾科技的修订稿已到，法务在看第 7 条。',
    priority: 'normal',
    people: ['p-wang', 'p-gu'],
    due: '下周二'
  },
  {
    id: 'm-pilot',
    title: '华东区门店试点',
    status: '三家试点门店的设备已到店，等店长确认上线时间。',
    priority: 'normal',
    people: ['p-fang', 'p-qiao', 'p-ye', 'p-su']
  },
  {
    id: 'm-budget',
    title: '下季度预算编制',
    status: '初稿周五截止，成本表还没收齐。',
    priority: 'normal',
    people: ['p-chen', 'p-zhou'],
    due: '周五'
  },
  {
    id: 'm-loose',
    title: '零散',
    status: '不属于任何事项的随手事。',
    priority: 'low',
    people: [],
    loose: true
  }
]

export function matterById(id: string): Matter | undefined {
  return MATTERS.find((m) => m.id === id)
}

export function personById(id: string): Person | undefined {
  return PEOPLE.find((p) => p.id === id)
}
