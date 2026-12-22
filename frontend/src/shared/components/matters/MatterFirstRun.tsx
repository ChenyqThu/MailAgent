// 一件活跃的事项都没有时的说明：从没用过，或者都归档了。宽窗口里在详情区，窄窗口里在清单里。

import { useTranslation } from 'react-i18next'
import { Briefcase } from 'lucide-react'

import { EmptyState } from '@shared/components/feedback/EmptyState'
import { Button } from '@shared/components/ui/button'

export interface MatterFirstRunProps {
  onCreate(): void
  /** 有已归档的事项，或没能确认有没有时给。 */
  onOpenArchived?: () => void
  /** 没能确认有没有已归档的事项时给。 */
  onRetryArchived?: () => void
}

export function MatterFirstRun({
  onCreate,
  onOpenArchived,
  onRetryArchived
}: MatterFirstRunProps): React.ReactElement {
  const { t } = useTranslation()
  return (
    <section className="flex h-full flex-col overflow-y-auto p-5 scrollbar-thin">
      <EmptyState
        fill
        icon={<Briefcase size={22} />}
        title={t(onOpenArchived ? 'matters.firstRun.allArchivedTitle' : 'matters.firstRun.title')}
        hint={t(
          onRetryArchived
            ? 'matters.firstRun.archivedUnknownHint'
            : onOpenArchived
              ? 'matters.firstRun.allArchivedHint'
              : 'matters.firstRun.hint'
        )}
        action={
          <div className="flex justify-center gap-2">
            {onRetryArchived ? (
              <Button variant="secondary" onClick={onRetryArchived}>
                {t('common.reload')}
              </Button>
            ) : null}
            {onOpenArchived ? (
              <Button variant="secondary" onClick={onOpenArchived}>
                {t('matters.firstRun.openArchived')}
              </Button>
            ) : null}
            {onRetryArchived ? null : (
              <Button onClick={onCreate}>{t('matters.create.submit')}</Button>
            )}
          </div>
        }
      />
    </section>
  )
}
