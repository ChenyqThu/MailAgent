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
parts/           跨场景复用的部件（本阶段只有 AssistantMark）
fixtures/        假数据：事项、决策卡、执行脚本、晨报、任务
scenes/<id>/     一个场景一个目录（本阶段只有 tokens：令牌图鉴，也是写法范例）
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

### `StepIcon`（暂在 `scenes/tokens/demos/StepIcon.tsx`）

步骤状态图标：`<StepIcon state="todo" | "running" | "done" | "waiting" | "stopped" size={16} />`，
之间用 `morph` 令牌变形（圆 → 环 → 勾）。run 场景需要时可以挪到 `parts/`。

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
