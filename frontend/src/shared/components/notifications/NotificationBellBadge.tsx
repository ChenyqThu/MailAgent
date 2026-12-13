// TitleBar 统一通知铃铛（task 08-20-notification-center 步骤 7；design §6.1）。
//
// **恒渲染**。通知中心没有 flag（owner 2026-08-20 拍板不做灰度，design §8.e），铃铛是常驻
// 入口 —— 按钮本身恒是一枚素图标（与旁边的快捷键帮助按钮同款），未读落在图标右上角的**叠加
// 式数字角标**上（danger 红 + 标题栏底色描边）。计数**加载完成前不显示角标**（请求失败同理）：
// 不闪一个假的 0，也不因为通知面挂了就让 chrome 少一个按钮。
//
// 角标形态是 2026-08-24 dogfood 的直接结论：此前「未读 > 0 → 整枚按钮换成一颗计数药丸」在
// 标题栏一排素图标里读不出来（owner 原话「顶部提示太弱」）。critical（`bySeverity.critical > 0`）
// 在同一枚角标上**加强一档**：外面多一圈同色光晕，**不加动画** —— 标题栏常驻的东西不该动。
//
// M3 批 C5 收编了 TitleBar 的另外两枚徽标（SystemAlertBadge / AgentPendingBadge），随之补了
// 第三档 **待办点**：`openByCategory.action_required > 0` 且未读为 0 时，素图标上挂一颗**静态**
// warn 圆点。理由是被收编的审批徽标是 **level 型**（挂着就在），而未读数是 **edge 型**（看过
// 一眼就掉）—— 只留未读的话「读了通知但没去批」会让 chrome 上什么都不剩。数字角标在场时它
// 不出：同一个角位上两枚点会分不清「几条未读」和「几项待办」。
//
// popover 用 createPortal 送到 <body>：TitleBar 有 backdrop-filter，会给 fixed 子元素造一个
// 层叠上下文，浮层留在里面会被裁（原右簇三枚 picker 同款理由，它们已退役）。横向落点走
// `useAnchoredPopover`（`.theme-popover` 写死的 right:12px 只对贴着视口右缘的按钮成立；铃铛
// 不在那个位置——dogfood 轮4 起整簇在顶栏左段——不按触发器实测会整整偏出一个面板宽）。

import { useCallback, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { Bell } from 'lucide-react'

import { HoverTip } from '@shared/components/ui/HoverTip'
import { OverlayScrim } from '@shared/components/ui/OverlayScrim'
import { cn } from '@shared/lib/cn'
import { DUR } from '@shared/lib/gsap'
import { useAnchoredPopover } from '@shared/hooks/useAnchoredPopover'
import { useExitAnimation } from '@shared/hooks/useExitAnimation'
import { useFocusTrap } from '@shared/hooks/useFocusTrap'
import { useKeymapShortcut } from '@shared/hooks/useKeymapShortcut'
import { useNotificationCenter } from '@shared/state/notification-center'
import { useToastInset } from '@shared/state/toast-inset'

import { NotificationPanel } from './NotificationPanel'
import { useNotificationUnreadCount } from './hooks'
import { bellBadgeState } from './notificationModel'

/** 徽标计数上限（design §6.1）。 */
const COUNT_CAP = 99

/** tooltip / aria 文案。未读（edge）与待办（level）是两件事，都在场时一句话里都要报数
 *  —— 只报未读会让「读过但没批」的待办在无障碍层面也消失。 */
function bellLabel(
  t: (key: string, options?: Record<string, unknown>) => string,
  unread: number,
  pending: number
): string {
  if (unread > 0 && pending > 0) {
    return t('notifications.tooltipBoth', { count: unread, pending })
  }
  if (unread > 0) return t('notifications.tooltip', { count: unread })
  if (pending > 0) return t('notifications.tooltipPending', { count: pending })
  return t('notifications.tooltipEmpty')
}

const PANEL_WIDTH = 380

export function NotificationBellBadge(): React.ReactElement {
  const { t } = useTranslation()
  const open = useNotificationCenter((s) => s.open)
  const setOpen = useNotificationCenter((s) => s.setOpen)
  useEffect(() => () => setOpen(false), [setOpen])
  const triggerRef = useRef<HTMLButtonElement>(null)
  // 出入场档比旁边几个 picker 重一档：这块面板 380×~520，picker 的 264px 小卡那套
  // （y:-6 / DUR.fast）套上来等于没动效。转轴仍是右上角 —— 面板右缘对齐铃铛，展开方向
  // 与视觉来源一致。
  const { shouldRender, scopeRef } = useExitAnimation<HTMLDivElement>(open, {
    backdrop: false,
    from: { autoAlpha: 0, y: -8, scale: 0.97, transformOrigin: 'top right' },
    enterDuration: DUR.base
  })
  const placement = useAnchoredPopover(triggerRef, scopeRef, shouldRender)
  useToastInset(open ? (placement?.right ?? 0) + PANEL_WIDTH : null)
  // 行菜单（Popmenu portal 档）不在浮层 DOM 里，它的 Tab 归自己管。
  const { handleTab } = useFocusTrap({
    open,
    containerRef: scopeRef,
    fallbackRef: scopeRef,
    ignoreOutsideTargets: true
  })
  const toggleOpen = useCallback(
    (evt: KeyboardEvent) => {
      evt.preventDefault()
      setOpen((o) => !o)
      return true
    },
    [setOpen]
  )
  useKeymapShortcut('notifications', toggleOpen)

  const unreadQuery = useNotificationUnreadCount()
  // 未加载 / 请求失败 → unread 为 null（不是 0）：下面据此不渲染计数点。
  const { unread, critical, pendingActionCount } = bellBadgeState(unreadQuery.data)
  const hasUnread = unread != null && unread > 0
  // 待办点只在计数徽标缺席时出场：未读 > 0 时 chrome 上已经有可见的东西了，两个一起挂
  // 反而分不清「几条未读」和「几项待办」。
  const showPendingDot = !hasUnread && pendingActionCount > 0

  useEffect(() => {
    if (!open) return
    const onPointer = (e: MouseEvent): void => {
      const target = e.target as Node | null
      if (!target) return
      if (scopeRef.current?.contains(target)) return
      if (triggerRef.current?.contains(target)) return
      // 🔴 行菜单（Popmenu portal 档）挂在 <body> 上、不在面板 DOM 里：上面两道判定会把
      // 「点 Snooze」当成点在面板外 → 整个面板先关掉、菜单的 onSelect 再也跑不到。按基座
      // 自己的标记放行（`data-popmenu-portal` 由 Popmenu 在 portal 档写在栈根上）。
      // 提示里的「撤销」同理：点它是在收回刚才的操作，面板要留着让人看到通知回来。
      if (target instanceof Element && target.closest('[data-popmenu-portal], [data-toast-id]')) {
        return
      }
      setOpen(false)
    }
    const onKey = (e: KeyboardEvent): void => {
      if (e.key !== 'Escape') return
      // 行菜单开着时 Esc 归它（Popmenu 自己也挂 document 监听）。两个监听在**同一个节点**
      // 上，Popmenu 的 stopPropagation 拦不住兄弟监听 —— 不判一下就会「一次 Esc 连面板
      // 一起关」。菜单退场动画期间标记还在，最坏是多按一次 Esc。
      if (document.querySelector('[data-popmenu-portal]')) return
      setOpen(false)
    }
    // 点击原生 WebContentsView（如受管浏览器）或切到其他窗口不会触发 document mousedown，
    // 用 window blur 兜底关闭。
    const onWindowBlur = (): void => {
      setOpen(false)
    }
    // 捕获阶段监听 mousedown，避免子区域（如邮件列表行/工具按钮）stopPropagation 后吞掉关闭。
    document.addEventListener('mousedown', onPointer, true)
    document.addEventListener('keydown', onKey)
    window.addEventListener('blur', onWindowBlur)
    return (): void => {
      document.removeEventListener('mousedown', onPointer, true)
      document.removeEventListener('keydown', onKey)
      window.removeEventListener('blur', onWindowBlur)
    }
  }, [open, scopeRef, setOpen])

  const label = bellLabel(t, unread ?? 0, pendingActionCount)

  return (
    <>
      <HoverTip asChild side="bottom" text={label} shortcut="notifications">
        <button
          ref={triggerRef}
          type="button"
          onClick={() => setOpen((o) => !o)}
          aria-live="polite"
          aria-label={label}
          aria-haspopup="dialog"
          aria-expanded={open}
          style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
          // 按钮的 chrome **不随未读变**（与右侧相邻的快捷键帮助按钮同款: rounded / p-1.5 /
          // ink-fg-2）—— 未读全部落在下面那枚叠加角标上。原先「未读 > 0 换成一颗计数药丸」
          // 的形态在标题栏里太轻，一屏 chrome 里读不出来 (owner 2026-08-24 dogfood)。
          className={cn(
            'group relative flex items-center justify-center p-1.5 rounded transition-colors duration-fast',
            'text-ink-fg-2 hover:text-ink-fg-1 hover:bg-ink-3 active:bg-ink-4'
          )}
        >
          <span className="relative inline-flex">
            <Bell size={13} strokeWidth={2} />
            {/* 待办点：**静态**（不 ping）；只在没有计数角标时出场。 */}
            {showPendingDot && (
              <span
                className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full bg-warn"
                data-testid="notification-pending-dot"
                aria-hidden
              />
            )}
          </span>
          {hasUnread && (
            // 叠加式计数角标（经典 notification badge）。绝对定位到按钮 padding 里，不参与
            // 布局 ⇒ 撑不高 TitleBar。底色 fail = 本仓 danger token；前景走 accent-fg（每个
            // 主题各自的 on-danger 前景）—— 写死 text-white 在深色主题的浅红底上过不了对比度。
            // 数字本身 aria-hidden：aria-label 已经把未读数报过一遍，不重复播报。
            <span
              data-testid="notification-unread-badge"
              aria-hidden
              className={cn(
                'absolute -top-0.5 -right-0.5 min-w-[15px] rounded-full px-[3px]',
                'bg-fail text-accent-fg text-[9.5px] leading-[15px] font-mono font-semibold',
                'text-center tabular-nums'
              )}
              style={{
                // 1.5px 标题栏底色描边把数字从铃铛笔画里切出来（面板里的未读点同款手法）；
                // critical 再叠一圈同色光晕 = 加强一档，**不加动画**。
                boxShadow: critical
                  ? '0 0 0 1.5px rgb(var(--ink-1)), 0 0 0 3.5px rgb(var(--c-fail) / 0.4)'
                  : '0 0 0 1.5px rgb(var(--ink-1))'
              }}
            >
              {unread > COUNT_CAP ? `${COUNT_CAP}+` : unread}
            </span>
          )}
        </button>
      </HoverTip>

      {shouldRender &&
        createPortal(
          <>
            {/* 全屏透明关闭层（仅 open 期间挂载，退场动画期间立即放行底层点击）：
                ① 兜住正文/预览 <iframe>（内部点击不向父 document 冒泡）；
                ② 以 no-drag 覆盖顶栏 TitleBar/TabStrip 的 drag 区（防止系统拖拽吞掉 mousedown）；
                ③ z-[59] 压在普通内容之上，严格低于浮窗本体（.theme-popover z-60）与行内 Popmenu（z-[60]）。 */}
            {open && (
              <OverlayScrim
                dismiss="free"
                onDismiss={() => setOpen(false)}
                data-testid="notification-popover-backdrop"
                aria-hidden="true"
                className="z-[59]"
                style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
              />
            )}
            <div
              ref={scopeRef}
              role="dialog"
              aria-modal="true"
              aria-label={t('notifications.title')}
              tabIndex={-1}
              onKeyDown={(e) => {
                if (handleTab(e)) return
                // 焦点在浮层里时，单键快捷键不该落到后面的页面上（E 会把背后那封邮件标记
                // 完成）。Esc 要放行给上面的 document 监听。
                if (e.key !== 'Escape' && !e.metaKey && !e.ctrlKey && !e.altKey) e.stopPropagation()
              }}
              className="theme-popover glass-pop flex flex-col focus:outline-none"
              style={
                {
                  width: PANEL_WIDTH,
                  // 短窗口下面板不撞视口底：根收口后，面板里唯一的滚动区（列表）自己降档
                  // （它是 overflow-y-auto 的 flex 子项，min-height 解析为 0 会跟着缩）。
                  ...(placement ? { right: placement.right, maxHeight: placement.maxHeight } : {}),
                  WebkitAppRegion: 'no-drag'
                } as React.CSSProperties
              }
            >
              <NotificationPanel onClose={() => setOpen(false)} />
            </div>
          </>,
          document.body
        )}
    </>
  )
}
