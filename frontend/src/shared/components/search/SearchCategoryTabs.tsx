import { useMemo } from 'react'
import { useTranslation } from 'react-i18next'
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type Modifier
} from '@dnd-kit/core'
import {
  SortableContext,
  arrayMove,
  horizontalListSortingStrategy,
  sortableKeyboardCoordinates,
  useSortable
} from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import {
  Briefcase,
  FileText,
  GripVertical,
  Loader2,
  Mail,
  MessageSquareMore,
  Users
} from 'lucide-react'

import { useContactsEnabled } from '@shared/components/contacts/hooks'
import { useMattersEnabled } from '@shared/components/matters/hooks'
import { useTeamsEnabled } from '@shared/components/teams/hooks'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { caps } from '@shared/lib/caps'
import { cn } from '@shared/lib/cn'
import { type SearchCategoryId, useSearchTabPage } from '@shared/state/search-tab'

const CATEGORY_ICON = {
  email: Mail,
  teams: MessageSquareMore,
  library: FileText,
  matters: Briefcase,
  contacts: Users
} as const satisfies Record<SearchCategoryId, typeof Mail>

const horizontalOnly: Modifier = ({ transform }) => ({ ...transform, y: 0 })

export interface SearchCategoryTabsProps {
  readonly counts?: Partial<Record<SearchCategoryId, number>>
  readonly hasMore?: Partial<Record<SearchCategoryId, boolean>>
  readonly loading?: Partial<Record<SearchCategoryId, boolean>>
  readonly showCounts?: boolean
  onSelectTab?(id: SearchCategoryId): void
  onReorderTabs?(nextOrder: readonly SearchCategoryId[]): void
}

interface SortableCategoryPillProps {
  readonly id: SearchCategoryId
  readonly selected: boolean
  readonly count: number
  readonly hasMore: boolean
  readonly showCount: boolean
  readonly loading: boolean
  onSelect(id: SearchCategoryId): void
}

function SortableCategoryPill({
  id,
  selected,
  count,
  hasMore,
  showCount,
  loading,
  onSelect
}: SortableCategoryPillProps): React.ReactElement {
  const { t } = useTranslation()
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id
  })
  const Icon = CATEGORY_ICON[id]

  return (
    <HoverTip asChild side="bottom" text={t('searchCategories.dragHint')}>
      <button
        ref={setNodeRef}
        type="button"
        {...attributes}
        {...listeners}
        role="tab"
        aria-selected={selected}
        data-testid={`search-tab-${id}`}
        onClick={() => onSelect(id)}
        style={{
          transform: CSS.Translate.toString(transform),
          transition
        }}
        className={cn(
          'inline-flex h-8 select-none items-center gap-1.5 rounded-lg border px-2.5 text-aux transition cursor-grab active:cursor-grabbing',
          selected
            ? 'border-coral/40 bg-coral/[0.12] font-medium text-ink-fg'
            : 'border-ink-border-soft bg-ink-fg/[0.04] text-ink-fg-2 hover:bg-ink-fg/[0.07] hover:text-ink-fg',
          isDragging && 'z-10 opacity-75 shadow-sm'
        )}
      >
        <GripVertical
          size={11}
          strokeWidth={1.75}
          className="shrink-0 text-ink-fg-3/70"
          aria-hidden
        />
        <Icon size={13} strokeWidth={1.8} className="shrink-0" aria-hidden />
        <span className="truncate">{t(`searchCategories.tabs.${id}`)}</span>
        {loading && (
          <Loader2
            size={12}
            strokeWidth={2}
            data-testid={`search-tab-loading-${id}`}
            className="shrink-0 animate-spin text-ink-fg-2 motion-reduce:animate-none"
            aria-hidden
          />
        )}
        {showCount && (
          <span
            data-testid={`search-tab-count-${id}`}
            className={cn(
              'ml-0.5 rounded-full px-1.5 py-px font-mono text-[10px] leading-none tabular-nums',
              selected ? 'bg-coral/20 text-ink-fg' : 'bg-ink-fg/[0.07] text-ink-fg-2'
            )}
          >
            {hasMore ? `${count}+` : count}
          </span>
        )}
      </button>
    </HoverTip>
  )
}

export function SearchCategoryTabs({
  counts,
  hasMore,
  loading,
  showCounts = true,
  onSelectTab,
  onReorderTabs
}: SearchCategoryTabsProps): React.ReactElement {
  const { t } = useTranslation()
  const teamsEnabled = useTeamsEnabled()
  const mattersEnabled = useMattersEnabled()
  const { enabled: contactsEnabled } = useContactsEnabled()
  const libraryEnabled = !caps.offCanvasNav

  const tabOrder = useSearchTabPage((s) => s.tabOrder)
  const activeTab = useSearchTabPage((s) => s.activeTab)
  const setActiveTab = useSearchTabPage((s) => s.setActiveTab)
  const reorderTabs = useSearchTabPage((s) => s.reorderTabs)

  const visibleTabs = useMemo(
    () =>
      tabOrder.filter((id) => {
        if (id === 'teams') return teamsEnabled
        if (id === 'library') return libraryEnabled
        if (id === 'matters') return mattersEnabled
        if (id === 'contacts') return contactsEnabled
        return true
      }),
    [tabOrder, teamsEnabled, libraryEnabled, mattersEnabled, contactsEnabled]
  )

  const effectiveActiveTab = visibleTabs.includes(activeTab)
    ? activeTab
    : (visibleTabs[0] ?? 'email')

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates })
  )

  const handleSelect = (id: SearchCategoryId): void => {
    if (onSelectTab) onSelectTab(id)
    else setActiveTab(id)
  }

  const handleDragEnd = (event: DragEndEvent): void => {
    const { active, over } = event
    if (!over || active.id === over.id) return
    const activeId = String(active.id)
    const overId = String(over.id)
    const fromIndex = tabOrder.indexOf(activeId as SearchCategoryId)
    const toIndex = tabOrder.indexOf(overId as SearchCategoryId)
    if (fromIndex < 0 || toIndex < 0) return
    const nextOrder = arrayMove(tabOrder, fromIndex, toIndex)
    if (onReorderTabs) onReorderTabs(nextOrder)
    else reorderTabs(nextOrder)
  }

  return (
    <div
      role="tablist"
      aria-label={t('searchCategories.ariaLabel')}
      className="mt-4 flex flex-wrap items-center gap-1.5"
    >
      <DndContext
        sensors={sensors}
        collisionDetection={closestCenter}
        modifiers={[horizontalOnly]}
        onDragEnd={handleDragEnd}
      >
        <SortableContext items={visibleTabs} strategy={horizontalListSortingStrategy}>
          {visibleTabs.map((id) => (
            <SortableCategoryPill
              key={id}
              id={id}
              selected={id === effectiveActiveTab}
              count={counts?.[id] ?? 0}
              hasMore={Boolean(hasMore?.[id])}
              showCount={showCounts}
              loading={Boolean(loading?.[id])}
              onSelect={handleSelect}
            />
          ))}
        </SortableContext>
      </DndContext>
    </div>
  )
}
