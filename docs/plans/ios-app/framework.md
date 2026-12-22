# 界面框架：UIKit

日期：2026-12-22。依据是 2026 年的开发者反馈和开源代码，不以官方推荐为准。

## 结论

App 内的界面全部用 UIKit。SwiftUI 只写桌面小组件和实时活动，因为系统只允许用它写。

两条理由：

1. **SwiftUI 最弱的地方，正好是这个 App 最重的地方**：长列表、流式聊天、键盘跟随、自定义转场、跟手的手势。
2. **SwiftUI 最大的好处是写得快，这个好处现在不值多少钱了。** 界面由 AI 写，UIKit 多出来的代码量不再决定选型。

## 支持 UIKit 的反馈

| 来源 | 说了什么 |
|---|---|
| [Granola 的 iOS 负责人，2026-06](https://blog.jacobstechtavern.com/p/my-secret-plot-to-kill-swiftui) | 用 AI 在一周内把 App 骨架从 SwiftUI 换成 UIKit。原因是转场做不满意、滚动卡、AI 聊天页流式输出时卡顿、和键盘配合差 |
| [同一作者的滚动测试，2026-03](https://x.com/jacobtechtavern/status/2034948354656894989) | 极复杂的列表，SwiftUI 每秒卡顿 3.4 次，UIKit 0.7 次；[内存](https://x.com/jacobtechtavern/status/2033906662805823750) 248 MB 对 92 MB |
| [Tron 的聊天页，2026-10](https://github.com/mhismail3/tron/issues/169) | 开源的 AI 聊天客户端。键盘弹出后，系统把 1.4 万点高的内容估成 22 万点，屏幕变空白。滚动代码已有 3174 行，其中多处专门修补这类问题 |
| [Hacker News 讨论，2026-08](https://news.ycombinator.com/item?id=49147263) | 334 条评论，提到 UIKit 的那些里批评 SwiftUI 的居多。做 AI 聊天 App 的人说长聊天列表 SwiftUI「很差」；独立开发者说简单页面用 SwiftUI，复杂和重性能的直接用 UIKit |
| [John Gruber，2026-06](https://daringfireball.net/2026/06/swiftui_only_makes_it_easy_to_develop_bad_apps) | 苹果自己的「手记」App 用 SwiftUI 写，文字编辑的撤销会丢内容，iOS 上也能复现 |
| [Steve Troughton-Smith、Gui Rambo 等，2026-02](https://mjtsai.com/blog/2026/02/04/xcode-26-3/) | 都说 AI 写 UIKit 的结果明显好于写 SwiftUI |

## 不支持的反馈

| 来源 | 说了什么 | 怎么看 |
|---|---|---|
| [Shopify，2026-09](https://shopify.engineering/shop-app-migration) | 因为 AI 降低了开发成本，放弃 React Native，每个平台各写一遍。12 周重写并上架，**iOS 选的是 SwiftUI** | 证明「AI 可以为每个端单独开发」成立，但没有证明必须用 UIKit。他们看重 SwiftUI 和安卓 Compose 的写法接近，我们没有安卓 |
| 四个开源邮件和聊天 App | 按 GitHub 代码搜索，引入 SwiftUI 的文件远多于 UIKit：Thunderbird 54 比 0，Infomaniak Mail 396 比 46，Proton Mail 418 比 87，Element X 621 比 72 | 新项目里 SwiftUI 仍是多数。但 [Element X 的聊天记录](https://github.com/element-hq/element-x-ios/blob/develop/ElementX/Sources/Screens/Timeline/TimelineTableViewController.swift) 用的是 UIKit 列表 |
| Hacker News 里的反对意见 | 有人用 iOS 27 新写了四个 App，全程不需要 UIKit；也有人认为 iOS 26 之后性能差距基本没了 | 差距在缩小，简单 App 用 SwiftUI 没问题 |
| [两](https://veheria.tech/blog/claude-code-ios-development/)[篇](https://blakecrosley.com/guides/ios-agent-development) AI 开发实践 | 说 AI 写 SwiftUI 更顺，主要理由是老 UIKit 项目里的 Storyboard 文件 AI 改不了 | 我们不用 Storyboard，这条影响不大。没有找到公开的对照测试 |

## 证据有多可靠

- 大多是个人经验。最有力的几条来自同一位作者。
- 「AI 写 UIKit 更好」有争议，要在真机小样里看实际返工量。
- X 上的帖子只搜到少量，没有覆盖到全部讨论。
- 「主流是 UIKit」没有找到依据。选它是因为适合这个 App，不是因为用的人多。

## 代价

- 界面代码估计多三到五成，已计入 [plan.md](plan.md) 第 5 节的工作量。
- 单元格复用、约束冲突、状态没刷新这几类错误要靠测试挡住。
- 桌面小组件仍要写少量 SwiftUI。

## 写法

- 不用 Storyboard，全部用代码写。
- 列表统一用 `UICollectionView` 加差异更新。
- 状态放 `@Observable` 对象，界面在 `updateProperties()` 里读取。这是 iOS 26 的正式接口，状态变了只刷新用到它的那块。
- 导航栏、标签栏、菜单、半屏面板用系统控件，自定义的只有内容和关键动效。
- 不引入第三方界面库。Markdown 渲染在真机小样里决定自己写还是用库。
- **界面和逻辑分开。** 逻辑做成独立模块，能在 Mac 上用命令行直接运行和测试。Shopify 的经验是，AI 开发手机 App 的瓶颈不在写代码，在每次都要开模拟器才能验证。

## 不装模拟器怎么开发

直接用真机。2026-12-22 在本机核实过：

- 手机已和 Xcode 配对，系统 26.7.3，开发者模式已开。
- 没有模拟器系统也能编译真机代码和图片资源。
- Xcode 自带的 `devicectl` 可以给手机截图和录屏，AI 能自己看到界面。

还没试过的是签名后装到手机上，放在阶段 0 第一项。需要自动跑大量界面测试时，用 GitHub 的云端 Mac，不占本机空间。
