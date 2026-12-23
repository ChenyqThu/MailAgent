// 动画图标统一出口（lucide-animated 改造，详见 ./AnimatedIcon.tsx + motion-gsap §10）。
//
// 上游 pqoqubbw/icons 的全量（约 460 个）已 vendor 进 ./animated/，出口就是下面这行
// `export *`（具名 export barrel，由 `pnpm icon:vendor` 生成）—— 想换主菜单图标直接
// 按名字 import，不必再逐个拉源码手工套壳。
//   · pqoqubbw 没有的一批（Mail/Inbox/Star/Globe 等）另从 AnimateIcons 收；两边都没有的
//     （Palette/BarChart3 等）仍从 lucide-react 直接 import 静态版，静止态是同一套 path。
//   · 🔴 不要为这批图标建 key → 组件的 eager 查表（理由见 ./animated/index.ts 头注）。
export {
  IconShell,
  AnimatedIconActiveProvider,
  ICON_EASE,
  ICON_DUR,
  type AnimatedIconProps
} from './AnimatedIcon'

export * from './animated'

// 第九批（per-folder 图标）：lucide folder 家族 24 个候选，用户逐个文件夹挑一个。
// 单个图标不逐一 re-export —— 消费方一律经 `folderIcon(key)` 拿组件（key 才是落库值，
// 逐个 import 会把「哪些 key 存在」这件事散到调用点）。
export {
  FOLDER_ICON_KEYS,
  DEFAULT_FOLDER_ICON,
  folderIcon,
  type FolderIconKey,
  type FolderIconComponent
} from './folderIcons'
// 渲染入口：调用方一律用 `<FolderGlyph iconKey={…} />`，不要自己查表再当组件名用。
export { FolderGlyph, type FolderGlyphProps } from './FolderGlyph'

// 内建 5 邮箱（收件箱/发件箱/草稿箱/已标旗/所有邮件）的图标单源 —— 侧边栏与设置页
// 内建邮箱行共读，**不开放自定义**。
export { MAILBOX_ICON_COMPONENT, type MailboxIconComponent } from './mailboxIcons'

export { StopIcon } from './StopIcon'

// 不动的图标：关闭和状态。Loader2 配 `animate-spin` 表示进行中。
export { CircleAlert, Globe, Loader2, TriangleAlert, X } from 'lucide-react'
// 邮件列表每一行都有的几枚：虚拟列表里行会反复挂载，动画版每枚都要多挂一套动画钩子。
export { Check, ChevronDown, Flag, Paperclip, Pin } from 'lucide-react'
// 联系人的性别标记，动态图标里没有。
export { Mars, Venus } from 'lucide-react'
// Teams 会话列表和消息里的头像图标，同样每一行都有。
export { BookMarked, Calendar, Hash, Users } from 'lucide-react'
// Teams 消息行和发送状态：同样每一行都有，一条消息的工具条就有七八枚。
export {
  Briefcase,
  CheckCheck,
  CircleHelp,
  CirclePause,
  Clock,
  Copy,
  CornerUpLeft,
  ExternalLink,
  FileText,
  ImageOff,
  MessageSquare,
  Phone,
  Reply,
  ShieldAlert,
  Sparkles,
  Trash2
} from 'lucide-react'
// 日历：翻页箭头、日程块和列表行上的状态，同样每一块都有；还有日程详情登记到 ⌘K 的几条命令。
export {
  ArrowUpRight,
  CalendarArrowUp,
  ChevronLeft,
  ChevronRight,
  CircleDashed,
  CircleX,
  Info,
  Pencil,
  Video
} from 'lucide-react'
// 资料库按文件类型分的图标、每一行的「更多」、列名旁的排序方向和树上的锁；另外几枚登记到 ⌘K。
export {
  ArrowDown,
  ArrowUp,
  Bot,
  CloudDownload,
  File,
  FileArchive,
  FileCode,
  FileSpreadsheet,
  Folder,
  FolderSymlink,
  Image,
  Lock,
  MoreHorizontal,
  Music,
  Presentation,
  SquareCheck,
  TextCursorInput
} from 'lucide-react'
// 写邮件、写 Teams 消息的格式工具栏和表格菜单：动态图标里只有其中几枚，一排里有的动有的不动更乱，整组用静态的。
export {
  ALargeSmall,
  AlignVerticalSpaceAround,
  AtSign,
  Ban,
  Baseline,
  BetweenHorizontalEnd,
  BetweenHorizontalStart,
  BetweenVerticalEnd,
  BetweenVerticalStart,
  Bold,
  Code,
  Columns3,
  Eye,
  EyeOff,
  Heading2,
  Highlighter,
  ImagePlus,
  ImageUp,
  Italic,
  Link2,
  List,
  ListOrdered,
  Minus,
  PanelTop,
  Pilcrow,
  Redo2,
  RemoveFormatting,
  Rows3,
  SquareCode,
  Strikethrough,
  Table2,
  TableCellsMerge,
  TableCellsSplit,
  TextQuote,
  Type,
  Underline,
  Undo2,
  Unlink
} from 'lucide-react'
// AI 对话的菜单和标题栏：动态图标里没有这几枚。
export { ArchiveRestore, Columns2, PictureInPicture2 } from 'lucide-react'
