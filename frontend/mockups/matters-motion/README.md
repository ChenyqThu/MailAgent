# 事项动效实验台（matters-motion）

「事项」页动效的可调原型。外壳负责场景导航、主题、强调色、减少动效、慢放、调参面板和统一重播；
每个场景只管自己的演示，动效数值一律从运行时取，这样面板上拖一下滑杆，演示和导出的代码就同时变。

- 只用假数据（`fixtures/`），不调后端，不依赖 Electron。
- 代码只放在这个目录。不改 `frontend/src/**`，不改 `package.json`，不加依赖。
- 复用产品代码：`@shared/*` 指向 `frontend/src/shared/*`，`@renderer/*` 指向 `frontend/src/electron/renderer/src/*`。
  样式直接引入产品的 `index.css`，所以 `bg-ink-2`、`text-ink-fg-1`、`--c-accent` 等令牌和产品里一致。

## 运行

在 `frontend/` 下执行：

```bash
# 开发（默认端口 5210，被占用会自动顺延；需要固定端口时加 --port 5301 --strictPort）
./node_modules/.bin/vite --config mockups/matters-motion/vite.config.ts

# 类型检查（必须零错误）
./node_modules/.bin/tsc --noEmit -p mockups/matters-motion/tsconfig.json

# 构建到 mockups/matters-motion/dist（相对路径，放到任意子路径下都能打开）
./node_modules/.bin/vite build --config mockups/matters-motion/vite.config.ts
```

地址带场景名：`http://localhost:5210/#tokens`。不带时打开 `today`，没有 `today` 就打开排序第一个。

## 目录

```
vite.config.ts   base './'，outDir 本目录 dist，端口 5210
tsconfig.json
index.html       <title> 下一行是 claude:search 描述
main.tsx         启动：读托管热数据 / localStorage → 应用主题 → 渲染外壳
mockup.css       外壳样式（lab-*）
lab/             外壳与运行时。场景只从 lab/index.ts 引入
parts/           跨场景复用的部件：AssistantMark、StepIcon、TrayGlyph
fixtures/        假数据：事项、决策卡、执行脚本、晨报、任务
scenes/<id>/     一个场景一个目录：today（今天 · 工作台）、deck、run、mark、ambient、rhythm、reduced、tokens（写法范例）
```

## 怎样加一个场景

1. 新建 `scenes/<id>/index.tsx`。`<id>` 只能是小写字母、数字和 `-`，必须和目录名一致，
   不能用托管页保留名（settings、sidebar、customize、upgrade、downloads、comment-*）。
2. 导出 `meta` 和默认组件。外壳用 `import.meta.glob` 自动收集，不用改任何注册表。

```tsx
// scenes/deck/index.tsx
import { motion } from 'motion/react'
import { useLabMotion, useKnobs, type SceneMeta } from '../../lab'
import { DECK_DECISIONS } from '../../fixtures'
import { knobs } from './tokens'

export const meta: SceneMeta = {
  id: 'deck',
  title: '决策卡堆',
  order: 20,
  summary: '一句话说明这个场景演示什么。',
  tokens: ['deal', 'throw', 'layout', 'press'], // 用到的核心令牌：面板里排在前面
  stage: { width: 720, align: 'top' }           // 可选，见下表
}

export default function DeckScene(): React.JSX.Element {
  const m = useLabMotion()
  const k = useKnobs(knobs)
  return (
    <div style={{ gap: k.cardGap }}>
      {DECK_DECISIONS.slice(0, 3).map((d, i) => (
        <motion.div
          key={d.id}
          layout
          initial={{ opacity: 0, y: m.reduced ? 0 : 12 }}
          animate={{ opacity: 1, y: 0 }}
          transition={m.reduced ? m.fade : m.deal(i)}
        >
          {d.title}
        </motion.div>
      ))}
    </div>
  )
}
```

约定的排序值（`order`），新场景按这个填，外壳按它排导航：

| id | order | | id | order |
|---|---|---|---|---|
| today | 10 | | ambient | 50 |
| deck | 20 | | rhythm | 60 |
| run | 30 | | reduced | 70 |
| mark | 40 | | tokens | 80 |

`stage` 选项：

| 字段 | 取值 | 默认 | 说明 |
|---|---|---|---|
| `width` | 数字（px）或 `'fluid'` | `'fluid'` | 舞台内容宽度。按产品真实尺寸给，例如主栏 720、抽屉 420；`fluid` 占满舞台 |
| `align` | `'top'` / `'center'` | `'top'` | 内容在舞台里贴顶还是竖直居中 |
| `surface` | `'app'` / `'plain'` | `'app'` | `app` 给一块产品底色（ink-0）的画框，`plain` 不画 |

窗口宽 1280 到 1728 都要能看：1280 时舞台可用宽度约 730 px（开着调参面板），宽于这个的固定宽度场景会横向滚动；关掉面板约 1050 px。

**窄窗口**（托管页面常嵌在 1200 px 甚至更窄的 iframe 里）：

| 窗口宽度 | 外壳 |
|---|---|
| ≥ 1280 | 导航 \| 舞台 \| 调参面板三列。首次访问（没有存过开合偏好）只有 ≥ 1360 才默认打开面板，手动开关之后以选择为准 |
| < 1280 | 调参面板改成浮在舞台右侧的抽屉（不占列），点顶栏「调参」、抽屉里的关闭按钮或按 Esc 关闭；减少动效时只淡入。顶栏去掉分段控件前的文字标签 |
| < 1100 | 强调色收进顶栏的小弹层，「跟随系统」显示为「系统」 |
| < 960 | 左侧导航收起，顶栏出现场景下拉（原生 select，显示场景名和 `#id`），「重播」「调参」只留图标 |
| < 800 | 舞台允许横向滚动，整页不会 |

场景的固定宽度按 720 px 以内给，舞台左右内边距固定 24 px，800 px 窗口里也不会横向滚动；不要在场景里依赖更窄的内边距。
外壳切场景后只在页面发生过用户操作（`navigator.userActivation.hasBeenActive`）时才把焦点放到舞台，
否则 iframe 的权限策略会报 `focus-without-user-activation`。场景里在挂载或自动演示时调用 `focus()` 要自己加同样的判断；
`useFocusStage()` 已经带了这个判断。

### 场景旋钮

令牌之外、只属于这个场景的参数（卡片间距、自动播放间隔等），写在 `scenes/<id>/tokens.ts`，
面板会自动把它们放进「本场景旋钮」，导出时列在注释里：

```ts
// scenes/deck/tokens.ts
import { defineKnobs } from '../../lab'

export const knobs = defineKnobs('deck', {
  cardGap: { label: '卡片间距', default: 8, min: 0, max: 24, step: 1, unit: 'px', help: '卡堆里相邻两张卡的竖直间距。' },
  autoplay: { label: '自动演示间隔', default: 2400, min: 800, max: 6000, step: 100, unit: 'ms', help: '没有操作时多久自动抛出下一张。' }
})
```

- 文件必须叫 `tokens.ts`，导出名随意（会扫描所有 `defineKnobs` 的返回值）。
- `defineKnobs` 的第一个参数必须等于场景 id。
- `unit` 可选 `'ms' | 'px' | '×' | ''`。旋钮的 ms 值是「1× 速度下」的值，用的时候自己过 `m.ms()` 或 `useLabSequence`。
- 可选的第三个参数改面板上的分组名：`defineKnobs(scene, defs, { title, subtitle })`。不给时标题是场景名、副标题是「场景旋钮」。
  部件自己的旋钮（例如 `parts/AssistantMark/knobs.ts` 挂在 mark 场景下）用它和场景旋钮区分开，导出注释里的标题也跟着变。

## 运行时 API（`lab/index.ts`）

所有动效数值都从 `useLabMotion()` 取。它已经按当前速度换算好、按减少动效开关给出状态。
**不要**在场景里直接 import `@shared/lib/motion-tokens` 的常量，否则慢放和调参都对它无效。

```ts
const m = useLabMotion()

m.tokens        // 当前 12 个核心令牌的值（含面板改动），1× 原值
m.speed         // 当前速度：1 / 0.5 / 0.25 / 0.1
m.reduced       // 是否减少动效（跟随系统 / 强制开 / 强制关 三选一的结果）
m.visible       // 窗口是否可见；不可见时停掉自己写的循环

m.spring('press' | 'swap' | 'panel' | 'layout', { velocity?, delay? })  // → motion Transition
m.tween('arm' | 'morph' | 'throw' | 'reveal' | 'shimmer' | 'undo' | 'wash' | 毫秒数, { ease?, delay? })
m.deal(i)               // 第 i 张发牌的 layout 弹簧 + 错开延迟；i ≥ maxStagger 直接到位
m.dealDelay(i)          // 同上的延迟毫秒（已换算），超出返回 null
m.throwMs(距离, 速度?)   // 抛出时长：没有速度或反向用键盘时长，否则 clamp(斜率×距离/速度, min, max)
m.throwTransition(距离, 速度?)
m.fade                  // 减少动效的通用替代：120 ms 透明度
m.instant               // { duration: 0 }
m.ms(1×毫秒)            // 换算成当前速度下的毫秒（setTimeout 用）
m.gsapSec(1×毫秒)       // 换算成 GSAP 用的秒（见下面 GSAP 一节）
m.gsapEase.standard     // GSAP 缓动名：standard / out / linear
m.ease.standard         // motion 可用的缓动：standard / out / linear
```

`tween` 的令牌名对应的时长：throw → 键盘时长 `key`，reveal → 每段 `segment`，shimmer → 周期 `period`，
其余是各自的 `duration`。`delay` 传 1× 毫秒，内部会换算。

### 四种技术怎么接

**motion/react**：把 `m.spring()` / `m.tween()` 当 `transition` 传就行。弹簧在速度 s 下的换算是
stiffness × s²、damping × s、mass 不变，所以形状不变、整体变慢。

```tsx
<motion.div animate={{ scale: pressed ? m.tokens.press.scale : 1 }} transition={m.spring('press')} />
```

**GSAP**：外壳在舞台根节点上把 `gsap.globalTimeline.timeScale` 设成当前速度，时长直接传 1× 秒即可。
推荐统一写 `m.gsapSec(ms)`，它在全局速度下等于 `ms / 1000`，在 `LabMotionScope` 里另设速度时也正确。

```tsx
useGSAP(() => {
  const tl = gsap.timeline()
  tl.from('.seg', { opacity: 0, y: m.tokens.reveal.rise, duration: m.gsapSec(m.tokens.reveal.segment),
                    stagger: m.gsapSec(m.tokens.reveal.gap), ease: m.gsapEase.standard })
}, { scope: ref, dependencies: [playKey, m], revertOnUpdate: true })
```

**CSS 动画**：舞台根节点上有这些变量，循环时长写成 `calc(令牌 / 速度)`：

- `--lab-speed`：当前速度
- `--tok-<令牌>-<参数>`：带单位的令牌值，例如 `--tok-shimmer-period: 1600ms`、`--tok-reveal-rise: 4px`、`--tok-deal-max-stagger: 5`
- `--lab-ease-standard` / `--lab-ease-out` / `--lab-ease-linear`

```css
.my-shimmer {
  background-size: 300% 100%;
  animation: my-shimmer calc(var(--tok-shimmer-period) / var(--lab-speed, 1)) linear infinite;
}
@keyframes my-shimmer { from { background-position: 100% 0 } to { background-position: 0 0 } }
```

**定时器编排**：用 `useLabSequence()`，不要直接 `setTimeout`。

```tsx
const seq = useLabSequence()
useEffect(() => seq.run(async ({ wait }) => {
  setStage('running'); await wait(600)   // 600 是 1× 毫秒，0.1× 时真的等 6 秒
  setStage('done')
}), [playKey])
```

- `run()` 会先取消上一段 `run()`，但**不清** `after()` 注册的定时器；`cancel()` 两种都清。组件卸载时全部自动清掉。
- 被取消的 `wait()` 会抛一个内部取消信号，`run()` 自己吞掉，脚本里不用 try/catch。
- 等待时长在调用 `wait()` 那一刻按当时的速度换算，中途改速度从下一个 `wait()` 生效。
- 单次延时用 `seq.after(ms, fn)`，返回取消函数。

### 减少动效

外壳的三档开关（跟随系统 / 强制开 / 强制关）是唯一依据。跟随系统时读 `@shared/hooks/useReducedMotion`。
写法统一按 spec 8.10：

- 位移、缩放、弹簧换成 `m.fade`（120 ms 透明度）或 `m.instant`。
- `initial` 里的位移在 reduced 时写 0：`initial={{ opacity: 0, y: m.reduced ? 0 : 12 }}`。
- 循环（转圈、呼吸、扫光）在 reduced 时不挂对应的 class / 不启动，改成静态表现。
  舞台根节点上有 `data-lab-reduced="true"`，CSS 里也可以用 `[data-lab-reduced='true'] .x { animation: none }`。
- 外壳里的 `MotionConfig` 特意设成 `reducedMotion="never"`：motion 不再自己读系统设置，否则「强制关」时
  系统开着减少动效仍会被 motion 吞掉动画，而且 motion 会在控制台报警告。所以 reduced 分支必须自己写。

### 其他钩子

| API | 用途 |
|---|---|
| `useKnobs(knobs)` | 读场景旋钮当前值，返回 `{ key: number }` |
| `useReplay(fn)` | 接管顶栏「重播」：注册后点重播只调 `fn`，不注册则外壳换 key 整个重挂场景 |
| `useStageKeydown(e => …)` | 舞台内的按键（输入框里打字、带 ⌘/Ctrl/Alt 时不触发） |
| `useFocusStage()` | 返回一个函数，把焦点放回舞台（点完场景里的按钮后继续收键盘） |
| `useDocumentVisible()` | 窗口是否可见（`m.visible` 同值） |
| `LabMotionScope` | 子树单独覆盖 `reduced` / `speed`，例如「同屏对比 1× 与减少动效」 |
| `useTuneToken()` | 返回 `(name) => …`，打开调参面板并定位到那个令牌 |
| `TOKEN_DEF_BY_NAME`、`summarizeToken(name, tokens)` | 令牌的说明文字和一行摘要（图例用） |

```tsx
<div className="grid grid-cols-2 gap-4">
  <LabMotionScope reduced={false}><Demo /></LabMotionScope>
  <LabMotionScope reduced><Demo /></LabMotionScope>
</div>
```

`LabMotionScope` 的 `speed` 对 motion、定时器、CSS（它在子树上重设 `--lab-speed`）都生效；
GSAP 的全局时间轴只有一条，所以子树速度只能经 `m.gsapSec()` 体现，别的 GSAP 写法会跟随全局速度。

**暂停**：窗口切到后台时舞台根节点带 `data-lab-paused="true"`，外壳 CSS 会暂停所有 CSS 动画；
自己写的 `requestAnimationFrame`、`setInterval` 或自动播放要看 `m.visible` 停掉。

## 部件

### `parts/AssistantMark`

助手标记：复用产品的 `BotAvatar`，外面加一层按状态变化的小指示。切换状态时标记本身不移动，指示画在尺寸框外的绝对定位层。

```tsx
import { AssistantMark, ASSISTANT_STATES, ASSISTANT_STATE_NAME, type AssistantState } from '../../parts/AssistantMark'

<AssistantMark state="running" size={22} label="正在整理材料" count={2} />
```

| prop | 类型 | 默认 | 说明 |
|---|---|---|---|
| `state` | `'resting' \| 'checking' \| 'running' \| 'drafting' \| 'waiting' \| 'done' \| 'stuck' \| 'error'` | 必填 | 休息 / 在看 / 在做 / 在写 / 等我 / 做完 / 卡住 / 出错 |
| `size` | `16 \| 22 \| 32 \| 48` | 22 | 头像边长 |
| `label` | `string` | — | 右侧文字，换字时上移 6 px 交替 |
| `count` | `number` | — | 只在 `waiting` 且尺寸大于 16 时显示为计数胶囊 |
| `alive` | `boolean` | false | 让 BotAvatar 自己的表情引擎动起来（默认静态，避免抢戏） |
| `className` | `string` | — | |

各状态的指示：在看 = 呼吸环，在做 = 转动的弧，在写 = 彩点 + 头像轻晃，等我 = 强调色点或计数，
做完 = 勾徽标（描线），卡住 = 虚线环，出错 = 失败色环。减少动效时只淡入淡出，不转、不呼吸。
指示的挖空描边色用 `--am-cutout` 设置（默认是应用底色 ink-0），放在卡片等别的底色上时覆盖它，例如 `style={{ '--am-cutout': 'rgb(var(--ink-2))' }}`。

### `parts/StepIcon`

步骤状态图标：`import { StepIcon, STEP_ICON_STATES, STEP_ICON_NAME } from '../../parts/StepIcon'`，
`<StepIcon state="todo" | "running" | "stuck" | "done" | "waiting" | "stopped" | "failed" size={16} />`，
之间用 `morph` 令牌变形（圆 → 环 → 勾）。run 场景的步骤清单和令牌图鉴都用它。

### `parts/TrayGlyph`

托盘图标：`TrayGlyph({ state: 'calm' | 'working' | 'attention', size, dnd, animated })`，`trayStateFor(assistantState)` 把助手状态换成托盘状态。

## 「主对话：现在和改后」（`scenes/chat`，`#chat`）

把聊天侧现在的动效和改后的方案左右并排，同一段脚本两栏同步走。依据是 `docs/plans/matters-assistant/chat-motion-audit.md` 第 5 节。窄窗口时两栏上下排。每一段都有单步按钮、「自动走一遍」，跟随外壳的重播。

| 段 | 左栏「现在」 | 右栏「改后」 |
|---|---|---|
| 一个回合里的流光 | 真实 `AssistantMessage`（头像行、思考块、工具组头各自流光） | 同一份消息和同一批工具卡，同一时刻只有一处流光；可切流光周期「现状」和「令牌」 |
| 工具卡状态槽 | 真实 `ToolTraceCard`（直接给 props，已过期那一态走不通运行时） | 同样的行版面，状态槽换成 `StepIcon` 变形；减少动效时可切「直接替换」「120 毫秒淡变」 |
| 审批牌堆批掉一张 | 真实 `ApprovalDeck` 和真实审批卡 | 同一个审批卡，牌堆外壳不重挂、位置保持、`layout` 补位、计数用 `CountSwap` |
| 回合头像行 | 真实 `TurnPresenceRow` | `AssistantMark` 指示层加换句；可切 28（32 缩到 0.875 倍近似）和 32 |
| 时间线收起 | 真实 `AssistantMessage` 里的 `TurnProcessGroup` | 同样的版面，回合结束时步骤按 `deal` 间隔淡出再收起 |
| 回答后的跟进建议 | 真实 `FollowupSuggestions` | 同一个建议按钮，按 `deal` 间隔依次进场 |

- 左栏用 `useAISDKRuntime` 加假的消息列表挂真实组件（做法同 `frontend/tests/shared/assistant/TurnProcessGroup.test.tsx` 的 Harness），回调接本场景自己的状态，不调后端、不碰 `window.api`；界面语言固定 `zh-CN`。`host.tsx` 在子树挂载前往身份缓存里写入默认值，免得回合头像行去请求后端。
- 左栏的真实组件只认**系统**的「减少动效」，不跟外壳上的开关和播放速度；右栏跟随外壳。场景顶部有一行说明。
- 审批牌堆一段里，脚本的「批准」是点卡上真实的批准按钮；右栏不加拖动、抛出、键盘作答和待确认。
- 假数据都在 `scenes/chat/data.ts`，全部虚构。

## 第二阶段的出口（组合场景从这里引）

组合时从下面这些出口引入，先读对应文件的类型和注释，再读那个场景的 `index.tsx` 看用法。

- **决策牌堆**：`scenes/deck/api.ts`。状态机 `createDeckStore` / `useDeck` / `useDeckState` / `useDeckEvents`（数据驱动和真人操作走同一批方法：`append`、`primary`、`choose`、`setAside`、`confirm`、`undo`、`stopRest` 等）；界面 `DecisionDeck`（`density: 'full' | 'compact'`，同屏多副牌时 `keyboard` 只给一副开）、`DeckHeader`、`DecisionCardView`、`UndoBar`、`UndoTray`、`handleDeckKey`；数据 `DECK_CARDS`、`ARRIVALS`。
- **运行可视化**：`scenes/run/api.ts`。`useRunSimulation(variant, options)`（`start`、`pause`、`resume`、`answer`、事件回调 `onNeedsMe`、`onDone` 等）和不依赖 React 的 `RunEngine`；组件 `RunPanel`（`chrome={false}` 可嵌进任务行；`onGoAnswer` 让步骤上的「去回答」交给页面处理）、`TaskRow`（根节点是 `<li>`；`markStill` 让行里的标记静帧）、`StepList`、`OutputCard`、`WashField`、`MatterInfoCard`、`SwapLine`；`useRunView`；全页流光认领 `useShimmerClaim`；旋钮 `runKnobs`。
- **简报和节奏**：`scenes/rhythm/exports.ts`。`BriefingBar`（晨间简报和补课，展开与显现都可受控；`count` 用外部的数覆盖条上的计数，`hideMark` 在页面已有全局标记时不再放标记）、`BriefingPushDown`（要和简报条放在同一个 `LayoutGroup` 里）、`Reveal` / `RevealSegment`、`useStagger` / `StaggerItem` / `useStaggeredValue`（第 6 项起与第 5 项同时到位，列表错开统一用这个）、`CountSwap` / `ProgressCount`。
- **助手标记**：`parts/AssistantMark`。可选 props：`still`（静帧，列表里非焦点的标记都加上）、`autoRest` 和 `onRest`（完成后自己回到休息）；另有 `MarkLabel`、`assistantLabel(state, { count, detail })`。
- **托盘图标**：`parts/TrayGlyph`。
- **步骤图标**：`parts/StepIcon`。

组合时要守住的三条全页规则：流光最多一处（用 `useShimmerClaim`）；循环中的助手标记最多一处（其余加 `still`）；接收键盘的牌堆最多一副。

## 「今天 · 工作台」（`scenes/today`，`#today`）

第一个组合场景：简报条、「需要我」牌堆、「助手正在做」和今天其余的会议与截止排成一栏（约 720 px），共用一份状态。

| 文件 | 内容 |
|---|---|
| `store.ts` | `createTodayStore()`：页面唯一的状态。里面有一副牌堆（`store.deck`）、每件 live 任务一个 `RunEngine`、快速添加、简报、截止的状态。`deriveTop(state, deckState)` 从这份状态推出顶部标记和那句话 |
| `clock.ts` | `PageClock`：页面自己的虚拟时钟（1× 毫秒），跟实验台速度走，后台、暂停时停。延迟出现的「确认关闭」卡、已解决行的停留都挂在它上面 |
| `director.ts` | 「演示一遍」的导演：脚本只调页面的公开入口（牌堆的 `primary` / `setAside`、`store.submitQuick` / `startProposals` / `goAnswer` ……），每一步先看当前状态再动 |
| `data.ts` | 本页的假数据：牌堆里的 3 张卡、简报（计数从牌堆来）、会议与截止、三种运行脚本、快速添加的拆分 |
| `Doing.tsx`、`NeedsMe.tsx`、`Agenda.tsx`、`Chrome.tsx` | 四块界面；`Chrome.tsx` 是演示条和顶部标记 |
| `tokens.ts` | 本页旋钮：拆解时长、跨区移动、行离场、已解决停留、关闭卡延迟、顶部完成停留、镜头移动、打字间隔、演示节拍 |

**一份状态**。顶部标记按优先级取：有卡在等 → 等我（「N 件事需要我」）；刚做完 → 做完（「已完成 · N 份产出」，停 `doneHold`）；
快速添加在拆 → 在看；有任务在跑 → 在做 / 在写 / 卡住（「助手正在做 N 件事」）；都没有 → 休息（「没有事情在等」）。
简报条上的数也取牌堆里的张数，不再各写各的。

**跨区的连带变化**。
- 运行中途问我：新卡用 `deck.append` 加到牌堆底部，前牌不动，只有计数跳一下；步骤上的「去回答」把那张卡调到最前，镜头移到牌堆。
- 作答：`answer` 事件里认出是运行的卡，调那个 `RunEngine.answer()`，任务接着跑；撤销会把运行退回到问我的那一刻。
- 任务跑完：进入「待审阅」，顶部标记打勾；`closeDelay` 之后来一张「确认关闭」卡。选「关闭」后行上显示「已解决」，停 `resolvedLinger` 再淡出，其余行补位。
- 牌上的「让助手去 Notion 里找」「开始」会在「助手正在做」里生出新任务；回复卡发出后，会议与截止里那一行变成「已发送」。
- 快速添加：一次可写几件事（换行、「；」、「。」分开），拆解 `splitMs` 后给出 开始 / 稍后，多件时有 全部开始 / 全部稍后。
  开始的任务用 GSAP Flip 从拆解结果移进列表（同一个 `data-flip-id`），其余行让位。

**自动演示**。「演示一遍」走两段：早上（展开简报 → 逐张过：回复草稿待确认再发送、让助手去 Notion 里找、稍后）和多步任务
（快速添加「准备周四的方案评审」→ 5 步、前三步并行 → 中途问我 → 去回答 → 接着跑完 → 收起成摘要、产出出现 → 确认关闭卡）。
可以暂停（页面一起冻结）、重来、结束；演示中点页面、滚动、按键或在快速添加里打字，都会把控制交给用户，演示停在那一拍，「继续演示」按当前状态接着走。

**键盘**（先点一下页面空白处）：牌堆的 J / K / 1–4 / Enter / E / S / Z / Esc，另加 B 展开简报、N 或 / 进快速添加；快速添加里 Enter 提交、Esc 回到页面。

开发时 `window.__today = { store, director }`，可以在控制台里用同一套入口驱动页面。

## 假数据（`fixtures/`）

全部从 `../../fixtures` 引入，类型在 `fixtures/types.ts`。人名、公司名都是虚构的。

| 导出 | 内容 |
|---|---|
| `PEOPLE`、`MATTERS`、`personById`、`matterById` | 11 个人、6 个事项（门店网络升级、季度方案评审、合同续签、试点、预算、零散） |
| `DECISIONS`、`DECK_DECISIONS`、`decisionById` | 11 张决策卡，覆盖 7 种类型：两张外发草稿（邮件 `dc-reply-lin`、Teams `dc-teams-su`）、一批 3 份草稿 `dc-batch-pilot`、一张过期卡 `dc-nudge-wang`、一张四选项批准卡 `dc-approve-browser`。`DECK_DECISIONS` 不含执行中提问用的 `dc-run-board` |
| `DECISION_KIND_LABEL`、`DECISION_EXITS`、`STALE_PRIMARY` | 类型中文名、每种类型的出口动作、过期卡的主按钮 |
| `RUN_REVIEW_PREP` | 执行脚本「准备周四的方案评审」：5 步，前 3 步并行，约 12.9 s 结束 |
| `RUN_REVIEW_PREP_ASK`、`RUN_REVIEW_PREP_STUCK` | 中途问我（6.4 s 处等 `dc-run-board`，带 `resume`）、卡住（10.5 s 停滞，15.5 s 阻塞） |
| `initialRunState`、`reduceRun`、`answerRun`、`runStateAt`、`focusStep`、`shiftEvents` | 把事件流折叠成状态的纯函数：`runStateAt(script, ms)` 直接得到某一时刻的状态，适合配合 `useLabSequence` 回放 |
| `MORNING_BRIEFING`、`CATCH_UP` | 晨报、离开后的补课（5 条） |
| `TASKS`、`ACTIVE_TASKS`、`TASK_STATUS_LABEL` | 10 个助手任务，覆盖全部 8 种生命线状态 |
| `formatAgo(分钟)` | 「刚刚」「12 分钟前」「3 小时前」「2 天前」 |

需要新数据时加在 `fixtures/` 里并从 `index.ts` 导出，别在场景里内联一大段；多个场景会共用。

## 调参面板与导出

- 面板分组顺序：本场景旋钮 → 本场景用到的令牌（`meta.tokens`）→ 其他令牌 → 其他场景的旋钮（折叠）。
- 每个参数有滑杆、数字框、范围、步长、一行说明；改过的有标记，可单独重置；「全部重置」要点两次确认。
- 「导出」页生成 TypeScript：与默认值不同的行带 `// 改：默认 …` 注释，可点「复制」或手动全选。
- 状态（参数改动 + 外壳开关 + 当前场景）存在 localStorage `matters-motion.lab.v1`，也交给托管页热数据
  （`window.claude.hot`），刷新后还在。localStorage 不可用时静默跳过。

## 文案规矩

- 中文，引号用「」。不用「你」「您」。中文和英文、数字之间留一个空格。
- 不用感叹号和表情。
- 不用这些词：赋能、抓手、闭环、沉淀、对齐、对标、拉通、打通、协同、联动、洞察、赛道、心智、链路、兜底。
- 人名、公司名只用虚构的。

## 动效规矩

- 只动 `transform` 和 `opacity`。扫光用 `background-position`。
- 动画进行中按键立刻生效：再按一次直接跳到终态（motion 的 `controls.complete()`、GSAP 的 `tl.progress(1)`），
  再处理新的输入，不排队等动画播完。
- 托管页限制：路由只用 `#名字`；不用 alert / confirm / prompt / 下载；剪贴板只在点击处理里调用并 catch；
  不引用外部地址。
