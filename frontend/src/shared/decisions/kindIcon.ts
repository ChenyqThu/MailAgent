// 每一类卡片的图标，牌面和事项页的行首共用。

import {
  BellRing,
  CircleCheck,
  Lightbulb,
  ListChecks,
  MessageCircleQuestion,
  Send,
  ShieldCheck
} from 'lucide-react'

import type { DecisionKind } from './types'

export const KIND_ICON: Record<DecisionKind, typeof Send> = {
  send: Send,
  review: ListChecks,
  answer: MessageCircleQuestion,
  approve: ShieldCheck,
  start: Lightbulb,
  reminder: BellRing,
  close: CircleCheck
}
