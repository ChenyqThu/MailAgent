// 报告正文里的图标：设计稿的图标名对应到 lucide 组件。
import {
  AlertCircle,
  AlertTriangle,
  Archive,
  ArrowRight,
  BarChart3,
  Bell,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Clock,
  Cog,
  Database,
  ExternalLink,
  FileSearch,
  FileText,
  Flag,
  Folder,
  History,
  Inbox,
  Info,
  Loader2,
  Mail,
  MessageSquare,
  Play,
  Plus,
  RefreshCw,
  Search,
  Send,
  SlidersHorizontal,
  Sparkles,
  X,
  Zap,
  type LucideIcon
} from 'lucide-react'

// 设计稿 icon name → lucide 组件。
const ICON_MAP: Record<string, LucideIcon> = {
  sparkles: Sparkles,
  alert: AlertTriangle,
  alertcircle: AlertCircle,
  checkcircle: CheckCircle2,
  check: Check,
  info: Info,
  folder: Folder,
  database: Database,
  zap: Zap,
  external: ExternalLink,
  clock: Clock,
  play: Play,
  cog: Cog,
  loader: Loader2,
  refresh: RefreshCw,
  barchart: BarChart3,
  chevronright: ChevronRight,
  chevrondown: ChevronDown,
  chevronleft: ChevronLeft,
  chevronup: ChevronUp,
  x: X,
  plus: Plus,
  search: Search,
  mail: Mail,
  history: History,
  message: MessageSquare,
  sliders: SlidersHorizontal,
  filesearch: FileSearch,
  filetext: FileText,
  inbox: Inbox,
  send: Send,
  archive: Archive,
  flag: Flag,
  bell: Bell,
  arrowright: ArrowRight,
  star: Sparkles
}

export function ReportIcon({
  name,
  size = 16,
  className,
  style
}: {
  name: string
  size?: number
  className?: string
  style?: React.CSSProperties
}): React.ReactElement {
  const C = ICON_MAP[name] ?? Folder
  return <C size={size} strokeWidth={1.75} className={className} style={style} aria-hidden="true" />
}
