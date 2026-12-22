import type { Agent } from './types'

export const JARVIS: Agent = {
  id: 'jarvis',
  name: 'Jarvis',
  role: '主助手',
  look: { shape: 'circle', color: '#5583d0' }
}

export const AGENTS: Agent[] = [
  JARVIS,
  {
    id: 'weekly',
    name: '周报助手',
    role: '每周五汇总进展',
    look: { shape: 'squircle', color: '#6da05b' }
  },
  {
    id: 'follow',
    name: '跟进助手',
    role: '盯住等别人回复的事',
    look: { shape: 'ghost', color: '#8a6cc8' }
  },
  {
    id: 'meeting',
    name: '会议助手',
    role: '会前准备、会后整理',
    look: { shape: 'cloud', color: '#4a9d97' }
  },
  {
    id: 'contract',
    name: '合同助手',
    role: '核对条款和日期',
    look: { shape: 'hexagon', color: '#e5b63c' }
  },
  {
    id: 'approval',
    name: '审批助手',
    role: '汇总待审批的单子',
    look: { shape: 'triangle', color: '#d4574e' }
  }
]
