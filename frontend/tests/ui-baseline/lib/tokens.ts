// 造数里出现的内容（backend/seed.py）。控件名称里遇到它们就换成类别名，
// 这样一类数据行只记一份。长的排在前面，避免被短的先替换掉。
const DATA: Record<string, string[]> = {
  邮件主题: [
    'Q2 launch checklist',
    'Budget review for the demo lab',
    '设计稿第二版反馈',
    'Vendor contract redlines',
    'Weekly sync notes',
    '新版首页文案确认',
    'Travel booking confirmation',
    'API rate limit question',
    'Onboarding plan draft',
    'Customer interview summary',
    '发布时间线调整',
    'Hiring panel availability',
    'Security questionnaire',
    'Invoice 2041',
    'Prototype feedback round'
  ],
  人名: [
    'Ada Lin',
    'Ben Ortiz',
    'Chloe Park',
    'Dev Rao',
    'Emma Novak',
    'Felix Braun',
    'Grace Osei',
    'Hiro Tanaka',
    'Iris Costa',
    'Jonas Weber',
    'Kira Vance',
    'Leo Marsh',
    '王一鸣',
    '赵清',
    '林夏',
    'Build Bot',
    'Noor Haddad',
    'Design List'
  ],
  事项: [
    'Launch v2 onboarding',
    'Vendor contract renewal',
    '客户访谈计划',
    'Demo lab budget',
    'Hiring: product designer'
  ],
  事项内容: [
    'Plan signed off',
    'Draft the outline',
    'Review with the design team',
    'Send the summary to stakeholders',
    '等供应商回复',
    'Keep the current rollout window',
    'Waiting on legal review',
    'Who owns the follow-up?',
    'Kickoff done',
    'Draft reviewed by design',
    'Legal asked for one change',
    'A short note about the next step.',
    'Legal review is the only open risk',
    'Legal review requested',
    'Chase the legal review',
    'Onboarding spec'
  ],
  文件: [
    'launch-outline.pdf',
    'mockup.png',
    'budget.csv',
    'notes.txt',
    'onboarding-plan.md',
    'meeting-notes.md',
    'api-limits.txt',
    'screens.png',
    'budget-2026.xlsx',
    'old-export.zip',
    'summary.png',
    'checklist.pdf',
    'invoice-2041.pdf',
    'agenda.pdf'
  ],
  日程: [
    'Design review',
    '1:1 with Ada',
    'Launch sync',
    '客户访谈',
    'Budget walkthrough',
    'Sprint planning',
    'Lab tour',
    'Hiring debrief',
    'Vendor call',
    'Quarterly review',
    'Offsite'
  ],
  会话: [
    'Launch crew',
    'General',
    'Design weekly',
    'Release room',
    'Product roadmap',
    'Announcements',
    'Quiet corner',
    'Partner briefing',
    'Spring release planning and cross-team dependency review with regional partners'
  ],
  对话: [
    'Plan the launch week',
    'Weekly summary draft',
    'Vendor contract questions',
    'About the launch checklist',
    'Launch group',
    'Release helper run'
  ],
  报告: ['Three messages need a reply'],
  通知: [
    'Mail sign-in needs attention',
    'A matter proposal is waiting for review',
    'Release helper finished',
    'Sync was slow this morning'
  ]
}

export const TOKENS: [string, string][] = Object.entries(DATA)
  .flatMap(([kind, values]) => values.map((value): [string, string] => [value, kind]))
  .sort((a, b) => b[0].length - a[0].length)
