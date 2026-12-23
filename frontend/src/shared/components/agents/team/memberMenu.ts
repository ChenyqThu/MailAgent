// 一位成员的操作菜单：列表行的右键和顶部条的「更多」都用这一份。

import type { TFunction } from 'i18next'

import type { PopmenuItem } from '@shared/components/ui/Popmenu'

import type { StartOptions } from '../useRunNowWithFeedback'
import { memberTabKey, type TeamMember, type TeamViewTab } from './teamMembers'
import type { MemberActions } from './useMemberActions'

export function memberMenuItems(
  t: TFunction,
  member: TeamMember,
  actions: MemberActions,
  {
    tab,
    onTab,
    onRun
  }: {
    /** 正在看的那一档不列；从列表打开时传 null，几档都列。 */
    tab: TeamViewTab | null
    onTab: (tab: TeamViewTab) => void
    onRun: (run: (opts?: StartOptions) => void) => void
  }
): PopmenuItem[] {
  const { run, toggle, addTrigger, exportConfig, remove } = actions
  const action = (id: string, label: string, onSelect: () => void): PopmenuItem => ({
    kind: 'action',
    id,
    label,
    onSelect
  })
  const groups: PopmenuItem[][] = [
    [
      ...(run ? [action('run', t('agentSettings.header.tryRun'), () => onRun(run))] : []),
      ...(toggle
        ? [
            action(
              'toggle',
              t(
                member.cfg?.enabled
                  ? 'palette.commands.agentDisable'
                  : 'palette.commands.agentEnable'
              ),
              toggle
            )
          ]
        : [])
    ],
    member.tabs
      .filter((other) => other !== tab)
      .map((other) =>
        action(
          `tab-${other}`,
          t('palette.commands.agentTab', { tab: t(memberTabKey(member, other)) }),
          () => onTab(other)
        )
      ),
    [
      ...(addTrigger ? [action('trigger', t('agents.custom.trigger.add'), addTrigger)] : []),
      ...(exportConfig ? [action('export', t('agents.custom.export'), exportConfig)] : [])
    ],
    remove
      ? [
          {
            kind: 'action',
            id: 'delete',
            label: t('palette.commands.agentDelete'),
            tone: 'danger',
            onSelect: remove
          }
        ]
      : []
  ]
  return groups
    .filter((group) => group.length > 0)
    .flatMap((group, i) =>
      i === 0 ? group : [{ kind: 'separator' as const, id: `group-${i}` }, ...group]
    )
}
