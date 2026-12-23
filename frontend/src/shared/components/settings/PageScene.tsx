// 设置子页页头的小插图：画出这一页管的是什么。
//
// 多数页是「图标、连线、图标」，在 SCENES 里只写图标、连线方向和哪个是主角（这一页配置的
// 东西）；说不成「谁连到谁」的几页单独画。同一个图标在各页意思相同：AppWindow 是 MailAgent，
// Monitor 是这台电脑，Bot 是助手，Cpu 是模型。
//
// 动画从静止画面开始，也回到静止画面，所以重播时不会闪空，没有动画时画面也是完整的。

import * as React from 'react'
import { motion, useAnimationControls, type Transition, type Variants } from 'motion/react'

import {
  ActivityIcon,
  AnimatedIconActiveProvider,
  AppWindowIcon,
  BellIcon,
  BlocksIcon,
  BookOpenIcon,
  BotIcon,
  BotMessageSquareIcon,
  BrainIcon,
  BriefcaseBusinessIcon,
  CalendarIcon,
  ClockIcon,
  CloudDownloadIcon,
  CpuIcon,
  DatabaseIcon,
  FlaskConicalIcon,
  FolderCheckIcon,
  FolderIcon,
  FolderTreeIcon,
  Globe,
  HistoryIcon,
  IdCardIcon,
  KeyRoundIcon,
  LanguagesIcon,
  LockIcon,
  MailIcon,
  MessageSquareIcon,
  MessageSquareMoreIcon,
  MonitorIcon,
  PaperclipIcon,
  PenToolIcon,
  PlugIcon,
  PlugZapIcon,
  RefreshCwIcon,
  RepeatIcon,
  ScanTextIcon,
  SearchIcon,
  SendIcon,
  ServerIcon,
  SmartphoneIcon,
  TagIcon,
  TerminalIcon,
  TriangleAlert,
  UserIcon,
  WrenchIcon
} from '@shared/components/icons'
import { useReducedMotion } from '@shared/hooks/useReducedMotion'
import { cn } from '@shared/lib/cn'
import { DUR, EASE_STANDARD } from '@shared/lib/motion-tokens'
import type { SettingsPageId } from '@shared/lib/settingsPages'

type Icon = React.ComponentType<{ size?: number; strokeWidth?: number }>
type Node = Icon | { hero: Icon }
/** `|` 是要先停下来等人点头的一段；空格表示两边没有关系。 */
type Link = '>' | '<' | '<>' | '|' | ' '
type Flow = readonly [Node, Link, Node] | readonly [Node, Link, Node, Link, Node]

const hero = (icon: Icon): Node => ({ hero: icon })

const SCENES: Readonly<Record<SettingsPageId, Flow | (() => React.ReactElement)>> = {
  'general/appearance': AppearanceArt,
  'general/body': BodyArt,
  'general/tabs': TabsArt,
  'general/about': [CloudDownloadIcon, '>', hero(AppWindowIcon)],

  'accounts/mail': [hero(MailIcon), '<>', AppWindowIcon],
  'accounts/folders': [MailIcon, '>', hero(FolderCheckIcon), '>', AppWindowIcon],
  'accounts/sync': [MailIcon, '>', hero(RefreshCwIcon), '<', CalendarIcon],
  'accounts/teams': [hero(MessageSquareMoreIcon), '>', MonitorIcon],
  'accounts/notion': [MailIcon, '>', hero(DatabaseIcon), '<', CalendarIcon],
  'accounts/signature': [hero(PenToolIcon), '>', MailIcon],

  'phone/phone': [AppWindowIcon, '<>', hero(SmartphoneIcon)],

  'ai/models': [MessageSquareIcon, '>', hero(CpuIcon), '<', LanguagesIcon],
  'ai/providers': [KeyRoundIcon, '>', hero(ServerIcon), '>', CpuIcon],
  'ai/privacy': PrivacyArt,
  'ai/rules': [BotIcon, '|', hero(UserIcon), '>', SendIcon],
  'ai/skills': [hero(BlocksIcon), '>', BotIcon],
  'ai/memory': [hero(BrainIcon), '>', BotIcon, '<', hero(IdCardIcon)],
  'ai/capabilities': [Globe, '>', hero(BotIcon), '<', HistoryIcon],
  'ai/feishu': [SmartphoneIcon, '<>', hero(BotIcon)],

  'connectors/connectors': [BotIcon, '<>', hero(PlugZapIcon), '<>', Globe],
  'connectors/tools': [BotIcon, '>', hero(WrenchIcon), '>', MailIcon],
  'connectors/mcp': [AppWindowIcon, '<', hero(PlugIcon), '<', BotMessageSquareIcon],

  'matters/autonomy': AutonomyArt,
  'matters/proactive': [ClockIcon, '>', hero(BotIcon), '>', BellIcon],
  'matters/routines': [ClockIcon, '>', hero(RepeatIcon), '>', BotIcon],
  'matters/shared': [hero(TagIcon), '>', BriefcaseBusinessIcon, '<', hero(BotIcon)],

  'notifications/system': [AppWindowIcon, '>', hero(BellIcon), '>', MonitorIcon],
  'notifications/scenarios': [MailIcon, '>', hero(BellIcon), '<', CalendarIcon],
  'notifications/feishu': [MailIcon, '>', hero(SmartphoneIcon), '<', TriangleAlert],

  'integrations/kos': [MailIcon, '>', hero(BookOpenIcon), '>', BotIcon],
  'integrations/attachments': [PaperclipIcon, '>', hero(ScanTextIcon), ' ', hero(TerminalIcon)],

  'realtime/library': [FolderIcon, '>', hero(FolderTreeIcon), '>', SearchIcon],
  'realtime/live': [MailIcon, '>', hero(ActivityIcon), '>', AppWindowIcon],
  'realtime/remote': [SmartphoneIcon, '>', hero(LockIcon), '>', MonitorIcon],

  'labs/labs': [hero(FlaskConicalIcon), '>', BotIcon]
}

/** 一拍：圆点走完一段连线的时间。 */
const BEAT = DUR.slow

export interface PageSceneHandle {
  /** 从头播一次；正在播时不重来。 */
  play(): void
}

interface PageSceneProps {
  id: SettingsPageId
  ref?: React.Ref<PageSceneHandle>
  className?: string
}

export function PageScene({ id, ref, className }: PageSceneProps): React.ReactElement {
  const reduce = useReducedMotion()
  const controls = useAnimationControls()
  const playing = React.useRef(false)

  const play = React.useCallback(() => {
    if (reduce || playing.current) return
    playing.current = true
    void controls.start('play').finally(() => {
      playing.current = false
    })
  }, [controls, reduce])
  React.useImperativeHandle(ref, () => ({ play }), [play])

  // 等整页淡入结束再播，两段动画叠在一起看不清。
  React.useEffect(() => {
    const timer = setTimeout(play, DUR.base * 1000)
    return () => clearTimeout(timer)
  }, [play])

  const scene = SCENES[id]
  const Art = typeof scene === 'function' ? scene : null
  return (
    <motion.div
      aria-hidden="true"
      data-scene={id}
      animate={controls}
      className={cn(
        'pointer-events-none flex h-[84px] w-[168px] shrink-0 select-none items-center justify-center',
        'overflow-hidden rounded-[var(--r-card)] bg-[var(--surface-card)]',
        className
      )}
    >
      <AnimatedIconActiveProvider active={false}>
        {Art ? <Art /> : <FlowArt flow={scene as Flow} />}
      </AnimatedIconActiveProvider>
    </motion.div>
  )
}

/** 白底细边的一块，节点和单独画的几幅共用。 */
const TILE = 'rounded-[var(--r-ctl)] bg-ink-2 ring-1 ring-[var(--hairline-strong)]'

function FlowArt({ flow }: { flow: Flow }): React.ReactElement {
  const nodes = flow.filter((_, i) => i % 2 === 0) as Node[]
  const links = flow.filter((_, i) => i % 2 === 1) as Link[]
  const { right, left } = departures(links)

  /** 第一个圆点到达的时刻；没有箭头指过来的是起点，开头就动。 */
  const reachedAt = (i: number): number => {
    const arrivals = [right[i - 1], left[i]].filter((at) => at !== undefined && at !== null)
    return arrivals.length > 0 ? Math.min(...arrivals) + 1 : 0
  }

  return (
    <>
      {nodes.map((node, i) => (
        <React.Fragment key={i}>
          <NodeTile node={node} at={reachedAt(i)} />
          {i < links.length ? <LinkLine link={links[i]} right={right[i]} left={left[i]} /> : null}
        </React.Fragment>
      ))}
    </>
  )
}

type Departure = number | null

/** 每段连线上，往右和往左的圆点各在第几拍出发。双向的先走完去程再走回程。 */
function departures(links: readonly Link[]): { right: Departure[]; left: Departure[] } {
  let beat = 0
  const right = links.map((link) => {
    if (link === '<' || link === ' ') return null
    const at = beat
    beat += link === '|' ? 2 : 1
    return at
  })
  const left = links.map((link, i) => {
    if (link !== '<' && link !== '<>') return null
    return (link === '<>' ? beat : 0) + (links.length - 1 - i)
  })
  return { right, left }
}

function NodeTile({ node, at }: { node: Node; at: number }): React.ReactElement {
  const isHero = 'hero' in node
  const Icon = isHero ? node.hero : node
  const variants: Variants | undefined = isHero
    ? {
        play: {
          scale: [1, 1.1, 1],
          transition: { duration: BEAT, delay: at * BEAT, ease: EASE_STANDARD }
        }
      }
    : undefined
  return (
    // 盖在连线上面：圆点从节点背后出来，再没入下一个节点背后，不会压到图标。
    <motion.span
      variants={variants}
      className={cn(
        TILE,
        'relative z-10 grid size-8 shrink-0 place-items-center',
        isHero ? 'text-ink-fg' : 'text-ink-fg-3'
      )}
    >
      <Icon size={18} />
    </motion.span>
  )
}

/** 圆点的起点和终点，都藏在节点背后。连线宽 24。 */
const DOT_FROM = -8
const DOT_TO = 26
/** 圆点停在关卡前的位置。 */
const DOT_AT_GATE = 4

const LINK_DASHES: Record<Link, string> = {
  '>': 'M4 6h3M10 6h3',
  '<': 'M11 6h3M17 6h3',
  '<>': 'M10 6h4',
  '|': 'M4 6h3',
  ' ': ''
}
const ARROW_HEAD = {
  stroke: 'currentColor',
  strokeWidth: 1.5,
  strokeLinecap: 'round',
  strokeLinejoin: 'round'
} as const

function LinkLine({
  link,
  right,
  left
}: {
  link: Link
  right: Departure
  left: Departure
}): React.ReactElement {
  const gate = link === '|'
  return (
    <span className="relative h-3 w-6 shrink-0">
      <svg viewBox="0 0 24 12" fill="none" className="absolute inset-0 text-ink-fg-3/70">
        <path d={LINK_DASHES[link]} stroke="currentColor" strokeWidth={2} />
        {left !== null ? <path d="M8 2.5 4.5 6 8 9.5" {...ARROW_HEAD} /> : null}
        {right !== null ? <path d="M16 2.5 19.5 6 16 9.5" {...ARROW_HEAD} /> : null}
      </svg>
      {gate ? <Gate /> : null}
      {right !== null ? (
        gate ? (
          <Dot
            at={right}
            beats={2}
            x={[DOT_FROM, DOT_AT_GATE, DOT_AT_GATE, DOT_TO]}
            times={GATE_TIMES}
          />
        ) : (
          <Dot at={right} x={[DOT_FROM, DOT_TO]} />
        )
      ) : null}
      {left !== null ? <Dot at={left} x={[DOT_TO, DOT_FROM]} /> : null}
    </span>
  )
}

/** 圆点走到关卡前、停下、等人点头后放行、过去，占两拍。 */
const GATE_TIMES = [0, 0.3, 0.7, 1]

function Gate(): React.ReactElement {
  return (
    <motion.span
      variants={{
        play: {
          scaleY: [1, 1, 0, 0, 1],
          transition: { duration: 2 * BEAT, times: [0, 0.55, 0.7, 0.9, 1], ease: EASE_STANDARD }
        }
      }}
      className="absolute left-[11px] top-0 h-3 w-0.5 bg-ink-fg-2"
    />
  )
}

function Dot({
  at,
  x,
  beats = 1,
  times
}: {
  /** 第几拍出发。 */
  at: number
  x: number[]
  beats?: number
  times?: number[]
}): React.ReactElement {
  const span = { duration: beats * BEAT, delay: at * BEAT }
  return (
    <motion.span
      variants={{
        play: {
          x,
          opacity: [0, 1, 1, 0],
          transition: {
            x: { ...span, times, ease: EASE_STANDARD },
            opacity: { ...span, times: [0, 0.1, 0.9, 1], ease: 'linear' }
          }
        }
      }}
      className="absolute left-0 top-[3px] size-1.5 rounded-full bg-ink-fg-2 opacity-0"
    />
  )
}

/** 单独画的几幅：从静止画面退回去，再重新走到静止画面。
 *  两段各写一条曲线：只写一条时，motion 对透明度按整段套用，对位移按每段套用，两者会错开。 */
const thereAndBack: Transition = {
  duration: 2 * BEAT,
  times: [0, 0.4, 1],
  ease: [EASE_STANDARD, EASE_STANDARD]
}

/** 一扇窗，一半是现在的主题，一半是相反的主题。 */
function AppearanceArt(): React.ReactElement {
  const lines = (line: string): React.ReactElement => (
    <span className="absolute left-0 top-0 h-14 w-24">
      <span className="absolute left-2.5 top-[15px] h-1 w-7 rounded-full bg-coral/100" />
      <span className={cn('absolute left-2.5 top-[26px] h-1 w-[76px] rounded-full', line)} />
      <span className={cn('absolute left-2.5 top-[37px] h-1 w-[54px] rounded-full', line)} />
    </span>
  )
  return (
    <span className={cn(TILE, 'relative h-14 w-24 overflow-hidden')}>
      {lines('bg-ink-fg-3/70')}
      {/* 外层往右移、里层往左移同样的距离：露出来的范围变了，内容不动。 */}
      <motion.span
        variants={{ play: { x: [0, 48, 0], transition: thereAndBack } }}
        className="absolute left-12 top-0 h-14 w-12 overflow-hidden bg-ink-fg"
      >
        <motion.span
          variants={{ play: { x: [0, -48, 0], transition: thereAndBack } }}
          className="absolute -left-12 top-0 h-14 w-24"
        >
          {lines('bg-ink-4/70')}
        </motion.span>
      </motion.span>
    </span>
  )
}

/** 字变大、行距拉开。 */
function BodyArt(): React.ReactElement {
  return (
    <span className={cn(TILE, 'flex h-14 w-32 items-center justify-center gap-3')}>
      <motion.span
        variants={{ play: { scale: [1, 0.75, 1], transition: thereAndBack } }}
        className="w-7 text-center text-xl font-semibold leading-none text-ink-fg"
      >
        Aa
      </motion.span>
      <span className="grid gap-1.5">
        {['w-10', 'w-14', 'w-14', 'w-8'].map((width, i) => (
          <motion.span
            key={i}
            variants={{ play: { y: [0, 6 - i * 4, 0], transition: thereAndBack } }}
            className={cn('h-1 rounded-full bg-ink-fg-3/70', width)}
          />
        ))}
      </span>
    </span>
  )
}

/** 第三个标签收回去，再打开。 */
function TabsArt(): React.ReactElement {
  const tab = 'relative grid h-4 w-7 place-items-center rounded-t-[var(--r-small)]'
  return (
    <span className={cn(TILE, 'relative h-14 w-32 overflow-hidden')}>
      <span className="flex h-5 items-end gap-0.5 overflow-hidden bg-ink-0 px-2">
        {[0, 1].map((i) => (
          <span key={i} className={cn(tab, 'z-10 bg-ink-0')}>
            <span className="h-0.5 w-3 rounded-full bg-ink-fg-3/70" />
          </span>
        ))}
        <motion.span
          variants={{ play: { x: [0, -30, 0], opacity: [1, 0, 1], transition: thereAndBack } }}
          className={cn(tab, 'bg-ink-2')}
        >
          <span className="h-0.5 w-3 rounded-full bg-ink-fg" />
        </motion.span>
      </span>
      <span className="absolute left-2.5 top-[30px] h-1 w-20 rounded-full bg-ink-fg-3/70" />
      <span className="absolute left-2.5 top-10 h-1 w-14 rounded-full bg-ink-fg-3/70" />
    </span>
  )
}

/** 号码被划掉，换成占位符。写法和「替换预览」里看到的一样。 */
function PrivacyArt(): React.ReactElement {
  return (
    <span
      className={cn(
        TILE,
        'flex h-14 w-32 flex-col items-center justify-center gap-1.5 font-mono text-micro'
      )}
    >
      <span className="relative w-24 text-center text-ink-fg-3">
        138 0013 8000
        <motion.span
          variants={{ play: { scaleX: [1, 0, 1], transition: thereAndBack } }}
          className="absolute inset-x-0 top-[7px] h-px origin-left bg-ink-fg-2"
        />
      </span>
      <motion.span
        variants={{ play: { y: [0, -4, 0], opacity: [1, 0, 1], transition: thereAndBack } }}
        className="font-semibold text-ink-fg"
      >
        [[PII_PHONE_1]]
      </motion.span>
    </span>
  )
}

/** 一头是你，一头是助手，滑块在中间来回。停在正中，免得被看成现在选的是哪一档。 */
function AutonomyArt(): React.ReactElement {
  return (
    <>
      <NodeTile node={UserIcon} at={0} />
      <span className="relative mx-2 h-1 w-14 shrink-0 rounded-full bg-ink-fg-3/40">
        <motion.span
          variants={{
            play: {
              x: [0, -20, 20, 0],
              transition: { duration: 3 * BEAT, times: [0, 0.25, 0.7, 1], ease: EASE_STANDARD }
            }
          }}
          className="absolute left-[22px] top-[-4px] size-3 rounded-full bg-ink-fg"
        />
      </span>
      <NodeTile node={BotIcon} at={0} />
    </>
  )
}
