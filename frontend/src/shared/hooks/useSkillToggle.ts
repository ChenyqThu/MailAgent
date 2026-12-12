// 技能开关：设置页的技能列表和输入框「技能」菜单共用一份行为。点了立刻变，不等服务端；保存失败
// 回到原来的位置，提示说哪个技能没切换成。两处读的是同一个 qk.skills() 缓存，改一处另一处跟着变。

import { useTranslation } from 'react-i18next'

import type { SkillSummary } from '@shared/api/types'
import { useMailApi } from '@shared/hooks/useMailApi'
import { patchCache, useOptimisticMutation } from '@shared/hooks/useOptimisticMutation'
import { inOrder } from '@shared/lib/inOrder'
import { qk } from '@shared/lib/queryKeys'

export function useSkillToggle(
  onSaved?: (skill: SkillSummary, next: boolean) => void
): (skill: SkillSummary, next: boolean) => void {
  const { t } = useTranslation()
  const api = useMailApi()
  const toggle = useOptimisticMutation({
    mutationFn: ({ skill, next }: { skill: SkillSummary; next: boolean }) =>
      inOrder(`skill-enabled:${skill.name}`, () => api.chat.setSkillEnabled(skill.name, next)),
    optimistic: ({ skill, next }) => [
      patchCache<SkillSummary[]>(
        qk.skills(),
        (current) => current.map((s) => (s.name === skill.name ? { ...s, enabled: next } : s)),
        { exact: true }
      )
    ],
    errorTitle: ({ skill }) => t('settings.toggleFailed', { name: skill.title }),
    onSuccess: (_data, { skill, next }) => onSaved?.(skill, next)
  })
  return (skill, next) => toggle.mutate({ skill, next })
}
