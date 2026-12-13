// L4 群聊 UX 批 — 清单列（列头 + 新建 + 行列表 + 空态）。
//
// 从 GroupChatWorkspace 抽出：那个文件现在是三栏壳，列表的选中 / 重命名这些行级状态住在这里。
// 删除能撤销（工作区做延迟提交），不弹确认。行本身见 GroupRow。
//
// 🔴 群聊是桌面-only（发言链路走本地 gateway）。建群本身走 serve-api，在 web 上会「建得出来但一句
// 话都发不了」——拿不到 gateway 时直接禁用入口并说明原因，不留这个洞。

import { Fragment, useCallback, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Pencil, Plus, Trash2 } from 'lucide-react'

import { cn } from '@shared/lib/cn'
import type { ListStatus } from '@shared/lib/listStatus'
import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { useNowTick } from '@shared/hooks/useNowTick'
import { contactKeysYield } from '@shared/components/contacts/useContactKeyboardNav'
import { useRegisterPaletteCommands } from '@shared/components/command/paletteCommands'
import { SkeletonRow } from '@shared/components/feedback/LoadingSkeleton'
import { QueryErrorState } from '@shared/components/feedback/QueryErrorState'

import { LeavingRow } from '@shared/components/ui/LeavingRow'
import { SessionSearchBox, SessionSearchEmpty } from '../SessionSearchBox'
import { useExitingRows } from '@shared/hooks/useExitingRows'
import { useListRowNav } from '../useListRowNav'
import { useSessionFilter } from '../useSessionFilter'
import type { GroupMemberMeta } from './members'
import { GroupRow, type GroupRowItem } from './GroupRow'
import type { GroupLiveTriple } from './useGroupTurnEvents'

export function GroupList({
  items,
  status,
  error,
  onRetry,
  memberMeta,
  activeId,
  liveBySession,
  sendingGroupIds,
  canCreate,
  unreadOf,
  narrow,
  navHidden,
  onSelect,
  onNew,
  onRename,
  onDelete
}: {
  /** 清单行（serve-api 的 origin='group' 列表；零消息群也在里面）。 */
  items: GroupRowItem[]
  /** 读取状态：失败时显示原因和重新加载，不显示成「还没有群聊」。 */
  status: ListStatus
  error?: unknown
  onRetry: () => void
  memberMeta: Map<string, GroupMemberMeta>
  activeId: number | null
  /** 服务端事件推出来的在场态（每群一份三元组）；labs off 恒空 Map。 */
  liveBySession: Map<number, GroupLiveTriple>
  /** 由界面发起、还没结束的那几轮所在的群（labs off 没有服务端事件，列表只能靠它）。 */
  sendingGroupIds: readonly number[]
  canCreate: boolean
  unreadOf: (item: GroupRowItem) => boolean
  narrow: boolean
  navHidden: boolean
  onSelect: (id: number) => void
  onNew: () => void
  onRename: (id: number, title: string) => void
  onDelete: (id: number) => void
}): React.ReactElement {
  const { t } = useTranslation()
  const [renamingId, setRenamingId] = useState<number | null>(null)
  // 相对时间的「现在」：整列一份、每分钟走一次。行不各自读时钟，同一批行口径一致。
  const now = useNowTick(60_000)
  // 子群 chip 的父群名：只从本列表自己的行里查（父群被删 / 不在这一屏 → chip 退回 `#id`，
  // 不为一个标注多打一次会话读）。
  const parentTitleById = new Map(items.map((i) => [i.id, i.title]))

  const [query, setQuery] = useState('')
  const visible = useSessionFilter(items, query)
  // 删除（含按 ⌫）后行先收起再离开；搜索时结果整批换，不做动画。
  const shown = useExitingRows(visible, groupIdOf, query.trim().length === 0)
  const searchRef = useRef<HTMLInputElement>(null)
  const clearSearch = (): void => {
    setQuery('')
    searchRef.current?.focus()
  }
  const focusSearch = useCallback((evt: KeyboardEvent): boolean => {
    if (contactKeysYield(evt.target)) return false
    evt.preventDefault()
    searchRef.current?.focus()
    return true
  }, [])
  const keys = { enabled: narrow || !navHidden }
  useKeymapShortcut('groupsSearch', focusSearch, keys)

  const listRef = useRef<HTMLDivElement>(null)
  const ids = visible.map((i) => i.id)
  const nav = useListRowNav({ listRef, ids, currentId: activeId })
  const removeRow = (id: number): void => {
    nav.keepFocus(id)
    onDelete(id)
  }
  const endRename = (id: number, keyed: boolean): void => {
    if (keyed) nav.keepFocus(id)
    setRenamingId(null)
  }
  useKeymapShortcut('groupsNavDown', nav.moveDown, keys)
  useKeymapShortcut('groupsNavUp', nav.moveUp, keys)
  useKeymapShortcut('groupsRename', (evt) => nav.actOnRow(evt, setRenamingId), keys)
  useKeymapShortcut('groupsDelete', (evt) => nav.actOnRow(evt, removeRow), keys)

  const active = items.find((i) => i.id === activeId)
  useRegisterPaletteCommands(
    'group',
    [
      {
        id: 'groupRename',
        label: t('groupChat.rename'),
        keywords: ['rename group', '改名 重命名'],
        icon: Pencil,
        shortcut: 'groupsRename',
        // 改名就在列表行里进行，行看不见时没有地方改。
        enabled: active !== undefined && keys.enabled && ids.includes(active.id),
        run: () => setRenamingId(activeId)
      },
      {
        id: 'groupDelete',
        label: t('groupChat.delete'),
        keywords: ['delete group', '删除群聊'],
        icon: Trash2,
        shortcut: 'groupsDelete',
        enabled: active !== undefined,
        run: () => {
          if (active !== undefined) onDelete(active.id)
        }
      }
    ],
    {
      title: t('palette.context.group', { title: active?.title ?? t('groupChat.defaultTitle') })
    }
  )
  // 建群只进 ⌘K，不占键位（⌘G 只导航到群聊）。web 上不能建群时整条不出现，原因写在按钮下面。
  useRegisterPaletteCommands(
    'groups',
    [
      {
        id: 'groupNew',
        label: t('groupChat.newGroup'),
        keywords: ['new group chat', '新建群聊 建群'],
        icon: Plus,
        enabled: canCreate,
        run: onNew
      }
    ],
    { title: t('groupChat.listTitle'), level: 'page' }
  )

  return (
    <aside
      data-nav-second
      className={cn(
        'glass-panel flex h-full shrink-0 flex-col overflow-hidden',
        // 09-01 侧栏批：清单列读对话域的记忆宽（默认 336），折叠时整列隐藏——与 AgentThreadList 同契约，
        // 否则 `[` 折叠后顶栏左段收到 56 而这一列纹丝不动，hairline 与列边界错开。
        narrow ? 'w-full' : 'w-[var(--app-second-w,336px)] border-r border-ink-border'
      )}
      style={
        navHidden && !narrow ? { width: 0, visibility: 'hidden', borderRightWidth: 0 } : undefined
      }
    >
      <div className="flex h-12 shrink-0 items-center px-3">
        <h2 className="min-w-0 flex-1 truncate text-body font-semibold text-ink-fg">
          {t('groupChat.listTitle')}
        </h2>
      </div>
      <div className="px-3 pb-2">
        <button
          type="button"
          onClick={onNew}
          disabled={!canCreate}
          className={cn(
            'flex h-8 w-full items-center gap-2 rounded-lg border border-ink-border-soft bg-ink-2 px-2.5',
            'text-body font-medium text-ink-fg transition-colors duration-fast hover:bg-ink-3',
            'disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-ink-2'
          )}
        >
          <Plus size={15} strokeWidth={2} className="shrink-0 text-coral" />
          <span className="truncate">{t('groupChat.newGroup')}</span>
        </button>
        {!canCreate && (
          <p className="mt-1.5 text-micro leading-relaxed text-ink-fg-3">
            {t('groupChat.desktopOnly')}
          </p>
        )}
      </div>
      {status === 'ready' && items.length > 0 && (
        <div className="px-3 pb-2">
          <SessionSearchBox
            value={query}
            onChange={setQuery}
            placeholder={t('groupChat.searchPlaceholder')}
            shortcut="groupsSearch"
            inputRef={searchRef}
          />
        </div>
      )}
      <div
        ref={listRef}
        onFocus={nav.onFocus}
        onKeyDown={nav.onKeyDown}
        className="scrollbar-thin flex-1 overflow-y-auto px-2 pb-2"
      >
        {status === 'pending' ? (
          <div role="status" aria-label={t('common.loading')}>
            {Array.from({ length: 3 }, (_, i) => (
              <SkeletonRow key={`group-skeleton-${i}`} />
            ))}
          </div>
        ) : status === 'error' ? (
          <QueryErrorState
            title={t('groupChat.listLoadFailed')}
            error={error}
            onRetry={onRetry}
            retryLabel={t('common.reload')}
          />
        ) : items.length === 0 ? (
          <div className="px-2 py-6 text-center text-meta text-ink-fg-3">
            {t('groupChat.emptyList')}
          </div>
        ) : visible.length === 0 ? (
          <SessionSearchEmpty title={t('groupChat.noMatch')} onClear={clearSearch} />
        ) : (
          <div className="flex flex-col gap-0.5">
            {shown.map(({ key, item, leaving }) => {
              const live = liveBySession.get(item.id) ?? null
              const row = (
                <GroupRow
                  rowProps={nav.rowProps(item.id)}
                  item={item}
                  parentTitle={
                    item.parent_session_id != null
                      ? (parentTitleById.get(item.parent_session_id) ?? null)
                      : null
                  }
                  memberMeta={memberMeta}
                  selected={item.id === activeId}
                  unread={item.id !== activeId && unreadOf(item)}
                  speaking={live != null || sendingGroupIds.includes(item.id)}
                  speakerId={live?.inFlight ?? null}
                  renaming={renamingId === item.id}
                  now={now}
                  onSelect={() => onSelect(item.id)}
                  onStartRename={() => setRenamingId(item.id)}
                  onSubmitRename={(next, keyed) => {
                    endRename(item.id, keyed)
                    onRename(item.id, next)
                  }}
                  onCancelRename={(keyed) => endRename(item.id, keyed)}
                  onDelete={() => removeRow(item.id)}
                />
              )
              return leaving ? (
                <LeavingRow key={`leaving-${key}`}>{row}</LeavingRow>
              ) : (
                <Fragment key={key}>{row}</Fragment>
              )
            })}
          </div>
        )}
      </div>
    </aside>
  )
}

function groupIdOf(item: GroupRowItem): number {
  return item.id
}
