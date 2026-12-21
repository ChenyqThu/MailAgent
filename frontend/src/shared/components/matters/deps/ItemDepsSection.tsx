// 行动项展开区里的「前置任务」小节：列出、可解除、从本事项的行动项里选着添加。
// 没有动画：展开和收起直接切换，因此没有需要减少动效的分支。

import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronRight, Plus, X } from 'lucide-react'

import { useCjkMonoSwap } from '@shared/i18n/cjk-mono'
import { cn } from '@shared/lib/cn'

import { useMattersApi } from '../hooks'
import { matterDetailQueryOptions } from '../matterDetailQuery'

import { depCandidates, depStatusText, depsOf, type ItemDep } from './itemDepsModel'
import { useItemDepWrites } from './useItemDeps'

/** 一条行动项最多几个前置（阶段 3 契约 9.1，服务端 `MAX_DEPS_PER_ITEM`）。到了就不给加，免得撞 409 */
const MAX_DEPS_PER_ITEM = 8

export function ItemDepsSection({
  matterId,
  itemId,
  deps
}: {
  matterId: string
  itemId: number
  /** 本事项全部活着的依赖 */
  deps: readonly ItemDep[]
}): React.ReactElement {
  const { t } = useTranslation()
  const api = useMattersApi()
  const microCls = useCjkMonoSwap('text-micro')
  const [open, setOpen] = useState(false)
  const [picking, setPicking] = useState(false)

  // 版本和候选都来自事项详情；事项页已经取过，这里命中同一份缓存。收起时不挂，免得白取一次
  const detail = useQuery({
    ...matterDetailQueryOptions(api, matterId),
    enabled: open,
    meta: { optional: '只用来取版本和候选；没取到时添加、解除按钮保持禁用，列表本身不依赖它' }
  })
  const writes = useItemDepWrites(matterId, detail.data?.matter.version ?? null)

  const own = depsOf(deps, itemId)
  const candidates = depCandidates(detail.data?.items ?? [], deps, itemId)
  const canWrite = detail.data !== undefined && !writes.isPending

  const buttonCls =
    'rounded-[var(--r-ctl)] px-1.5 py-0.5 text-ink-fg-3 transition-colors duration-fast hover:bg-ink-3 hover:text-ink-fg disabled:opacity-50'

  return (
    <div data-testid="item-deps-section" className="mt-1.5">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className={cn(
          'inline-flex items-center gap-1 text-ink-fg-3 transition-colors duration-fast hover:text-ink-fg-2',
          microCls
        )}
      >
        {open ? <ChevronDown size={11} /> : <ChevronRight size={11} />}
        {t('assistant.task.deps.title', { count: own.length })}
      </button>
      {open && (
        <div className="mt-1 space-y-1 pl-4">
          {own.length === 0 && (
            <p className={cn('text-ink-fg-3', microCls)}>{t('assistant.task.deps.empty')}</p>
          )}
          <ul className="space-y-1">
            {own.map((dep) => (
              <li
                key={dep.dep_id}
                data-testid="item-dep-row"
                className="flex min-w-0 items-center gap-1.5"
              >
                <span className={cn('min-w-0 truncate text-ink-fg-2', microCls)}>
                  {dep.depends_on_title}
                </span>
                <span className={cn('shrink-0 text-ink-fg-3', microCls)}>
                  {depStatusText(dep.depends_on_status, t)}
                </span>
                <button
                  type="button"
                  aria-label={t('assistant.task.deps.removeLabel', { title: dep.depends_on_title })}
                  disabled={!canWrite}
                  onClick={() => void writes.remove(dep.dep_id)}
                  className={cn('shrink-0', buttonCls)}
                >
                  <X size={11} />
                </button>
              </li>
            ))}
          </ul>
          {own.length >= MAX_DEPS_PER_ITEM ? (
            <p className={cn('text-ink-fg-3', microCls)}>
              {t('assistant.task.deps.limit', { count: MAX_DEPS_PER_ITEM })}
            </p>
          ) : !picking ? (
            <button
              type="button"
              data-testid="item-dep-add"
              disabled={!canWrite}
              onClick={() => setPicking(true)}
              className={cn('inline-flex items-center gap-1', buttonCls, microCls)}
            >
              <Plus size={11} />
              {t('assistant.task.deps.add')}
            </button>
          ) : (
            <div
              role="group"
              aria-label={t('assistant.task.deps.pickLabel')}
              className="flex flex-wrap items-center gap-1"
            >
              {candidates.length === 0 && (
                <span className={cn('text-ink-fg-3', microCls)}>
                  {t('assistant.task.deps.noCandidates')}
                </span>
              )}
              {candidates.map((candidate) => (
                <button
                  key={candidate.id}
                  type="button"
                  data-testid="item-dep-candidate"
                  data-item={candidate.id}
                  disabled={!canWrite}
                  onClick={() =>
                    void writes
                      .add({ itemId, dependsOnItemId: candidate.id })
                      .then((added) => added && setPicking(false))
                  }
                  className={cn(
                    'max-w-[16rem] truncate border border-ink-border',
                    buttonCls,
                    microCls
                  )}
                >
                  {candidate.title}
                </button>
              ))}
              <button
                type="button"
                aria-label={t('assistant.task.deps.pickClose')}
                onClick={() => setPicking(false)}
                className={buttonCls}
              >
                <X size={11} />
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
