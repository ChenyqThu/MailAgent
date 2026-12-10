// 团队对话欢迎语里「它什么时候会自己动」：总开关关着就不会自动运行，不能说成按排程跑。
import { describe, expect, test } from 'vitest'

import type { ReportAgentConfig } from '@shared/api/types'
import { memberScheduleHint } from '../../src/shared/components/agents/team/teamScheduleHint'

const t = (key: string): string => key.replace('team.welcome.schedule.', '')
const hint = (cfg: object): string =>
  memberScheduleHint(cfg as unknown as ReportAgentConfig, t, 'zh-CN')
const email = (enabled: boolean): object => ({ kind: 'email_filter', enabled, sender_pattern: 'a' })

describe('memberScheduleHint', () => {
  test.each([
    ['custom', { trigger: { v: 2, triggers: [email(true)] } }, 'event'],
    ['report', { schedule: { cadence: 'daily' } }, 'report'],
    ['contact_profile', {}, 'daily']
  ])('%s：启用时照说，停用时说明不会自动运行', (type, over, on) => {
    expect(hint({ type, enabled: true, ...over })).toBe(on)
    expect(hint({ type, enabled: false, ...over })).toBe('disabled')
  })

  test('条件全停用 = 没有定时任务，不论总开关', () => {
    const trigger = { v: 2, triggers: [email(false)] }
    expect(hint({ type: 'custom', enabled: true, trigger })).toBe('manual')
    expect(hint({ type: 'custom', enabled: false, trigger })).toBe('manual')
  })
})
