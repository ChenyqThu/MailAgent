import { API_PORT } from './constants'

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
    'Hiring: product designer',
    // seed_tasks
    'Spring newsletter'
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
    'agenda.pdf',
    // lib/library.ts
    'release-guide.md',
    'pricing-review.pdf',
    'forecast.xlsx',
    'roadshow.pptx',
    'scanned-contract.pdf',
    'cover-photo.png',
    'landing-page.html',
    'walkthrough.mp4',
    'archive-2024.zip',
    'lost-notes.md',
    'legacy-export.md',
    'full-log.md',
    'offsite-agenda.icloud',
    'pricing-review.md',
    'kickoff-recording.docx',
    'stale-summary.docx',
    'brand-colors.pdf',
    'style-notes.md',
    'old-brief.md',
    'duplicate-list.csv',
    'Spring release handbook with every regional checklist, owner list and rollback note.md'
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
    'Offsite',
    // lib/calendar.ts
    'Design sprint',
    'Partner visit',
    'Release day',
    'Weekly planning',
    'Metrics review',
    'Roadmap draft',
    'Vendor demo',
    'Pricing review',
    'Town hall',
    'Contract call',
    'Standup',
    'Data sync',
    'Interview loop',
    'Copy check',
    'Press brief',
    'Partner call',
    '周报讨论',
    'Focus block',
    '预算对齐',
    'Support rota'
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
    'Release helper run',
    // lib/chat.ts
    'Release notes draft',
    '整理客户访谈记录',
    'A very long conversation title about pricing, onboarding, partner briefing and every open dependency',
    'Budget follow-up',
    '周报素材',
    // lib/agents.ts
    '发布说明再短一点',
    '还没进台账的一次执行'
  ],
  成员: ['Meeting briefer', 'Spring launch watcher for every regional partner and open dependency'],
  运行: [
    // lib/agents.ts
    '写好了发布说明，等你批准',
    'Collected the open release items across pricing, onboarding, partner briefing and every regional dependency, then drafted a note for the team',
    '没有新的未完成项',
    '手动试跑一次',
    '合并了 2 组重复联系人',
    '更新了 6 位联系人的画像',
    '同步 12 个项目'
  ],
  报告: [
    'Three messages need a reply',
    // lib/reports.ts
    'Spring release readiness review covering pricing, onboarding, partner briefing and every open dependency across the regional teams',
    'Q1 发布公告初稿',
    '两封邮件要在今天回复',
    '两件事项需要你推进',
    '这段时间没有新邮件',
    '二月回顾',
    '基础统计'
  ],
  通知: [
    'Mail sign-in needs attention',
    'A matter proposal is waiting for review',
    'Release helper finished',
    'Sync was slow this morning'
  ],
  // seed_tasks
  任务: [
    'Collect the photo credits',
    'Approve the cover image',
    '等法务确认措辞',
    'Answer Grace about the print run',
    'Tidy the contributor list',
    'Choose the send time',
    'Export the subscriber list',
    'Reply to Hiro about the rate limit',
    'Confirm the panel slot with Iris',
    'Rename the archive folder',
    'Book the meeting room',
    'Return the badge',
    'Draft the opening paragraph',
    'Send the preview to the team',
    'Send Leo the venue shortlist',
    'Plan the reader survey'
  ],
  // lib/settings-fixtures.ts
  手机: ['我的 iPhone', '放在公司抽屉里专门用来测试新版本的那台旧手机'],
  // 设置页会显示网页地址，端口随 UIB_PORT 变。
  本机地址: [`127.0.0.1:${API_PORT}`]
}

export const TOKENS: [string, string][] = Object.entries(DATA)
  .flatMap(([kind, values]) => values.map((value): [string, string] => [value, kind]))
  .sort((a, b) => b[0].length - a[0].length)
