import { useState } from 'react'

import { Row } from '@shared/components/settings/parts/Row'
import {
  ArchiveIcon,
  CornerUpLeftIcon,
  FlagIcon,
  PlusIcon,
  SparklesIcon
} from '@shared/components/icons'
import { Avatar } from '@shared/components/ui/Avatar'
import { Button } from '@shared/components/ui/button'
import { Checkbox } from '@shared/components/ui/checkbox'
import { HoverTip } from '@shared/components/ui/HoverTip'
import { ListRow } from '@shared/components/ui/ListRow'
import { OverflowMenu } from '@shared/components/ui/OverflowMenu'
import { PageHeader } from '@shared/components/ui/PageHeader'
import { SegmentedControl } from '@shared/components/ui/segmented'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@shared/components/ui/select'
import { StatusText } from '@shared/components/ui/StatusText'
import { Surface } from '@shared/components/ui/Surface'
import { Switch } from '@shared/components/ui/switch'

import { MAILS, TASKS } from './data'
import { Board } from './kit'
import { query, type Settings } from './look'
import { MailRow } from './MailRow'

export function Scenes({ settings }: { settings: Settings }): React.ReactElement {
  return (
    <div className="grid gap-6">
      <MailScene />
      <div className="grid gap-6 min-[1000px]:grid-cols-2">
        <SettingsScene />
        <TaskScene />
      </div>
      <div className="grid gap-6 min-[1000px]:grid-cols-2">
        <FrameBox name="menu" title="右键菜单" height={420} settings={settings} />
        <FrameBox name="confirm" title="确认弹窗" height={420} settings={settings} />
      </div>
    </div>
  )
}

/** 菜单和弹窗会盖住整个窗口，放进小窗口里才能一直开着。 */
export function FrameBox({
  name,
  title,
  height,
  settings
}: {
  name: string
  title: string
  height: number
  settings: Settings
}): React.ReactElement {
  const src = query(settings, { frame: name })
  return <iframe key={src} title={title} src={src} className="g-frame" style={{ height }} />
}

function IconAction({
  label,
  children
}: {
  label: string
  children: React.ReactNode
}): React.ReactElement {
  return (
    <HoverTip asChild text={label} side="bottom">
      <Button variant="ghost" size="sm" aria-label={label} className="w-7 px-0">
        {children}
      </Button>
    </HoverTip>
  )
}

function MailScene(): React.ReactElement {
  const [open, setOpen] = useState('m1')
  const mail = MAILS.find((m) => m.id === open)!
  return (
    <Board className="grid min-[700px]:grid-cols-[minmax(280px,360px)_minmax(0,1fr)]">
      <div className="min-w-0 border-[var(--hairline)] p-1.5 max-[699px]:border-b min-[700px]:border-r">
        {MAILS.map((m) => (
          <MailRow key={m.id} mail={m} selected={m.id === open} onOpen={() => setOpen(m.id)} />
        ))}
      </div>
      <div className="min-w-0">
        <div className="flex h-12 items-center gap-1 border-b border-[var(--hairline)] px-3 min-[700px]:px-5">
          <Button size="sm">
            <CornerUpLeftIcon size={14} />
            回复
          </Button>
          <Button size="sm" variant="ghost">
            全部回复
          </Button>
          <Button size="sm" variant="ghost">
            转发
          </Button>
          <span className="flex-1" />
          <IconAction label="归档">
            <ArchiveIcon size={15} />
          </IconAction>
          <IconAction label="标旗">
            <FlagIcon size={15} />
          </IconAction>
          <OverflowMenu
            portal
            items={[
              { kind: 'action', id: 'unread', label: '标为未读', onSelect: () => {} },
              { kind: 'action', id: 'move', label: '移到文件夹', onSelect: () => {} },
              { kind: 'action', id: 'delete', label: '删除', tone: 'danger', onSelect: () => {} }
            ]}
          />
        </div>
        <div className="max-w-[760px] px-5 py-6 min-[700px]:px-8">
          <h3 className="text-xl font-semibold leading-7 text-ink-fg">{mail.subject}</h3>
          <div className="mt-4 flex items-center gap-3">
            <Avatar name={mail.name} id={mail.email} size={36} />
            <div className="min-w-0 flex-1">
              <div className="truncate text-body font-medium text-ink-fg">{mail.name}</div>
              <div className="truncate text-aux text-ink-fg-2">发给我，抄送何知远</div>
            </div>
            <div className="text-aux tabular-nums text-ink-fg-2">{mail.time}</div>
          </div>
          <Surface className="mt-5">
            <div className="flex items-center gap-1.5 text-aux font-medium text-ink-fg-1">
              <SparklesIcon size={14} className="text-ai" />
              摘要
            </div>
            <p className="mt-1.5 text-body leading-6 text-ink-fg">
              {mail.preview}。对方在等一个明确的日期，回复之前先确认测试安排。
            </p>
          </Surface>
          <div className="mt-6 space-y-4 text-body leading-6 text-ink-fg">
            <p>你好，</p>
            <p>
              上午和客户过了一遍计划，他们希望周四之前拿到最终版本。目前还差两项测试没有跑完，何知远说今晚可以排进去。
            </p>
            <p>麻烦你今天下班前确认一下日期，我好回复对方。</p>
            <p>林越</p>
          </div>
        </div>
      </div>
    </Board>
  )
}

function SettingsScene(): React.ReactElement {
  const [on, setOn] = useState({ mail: true, quiet: false })
  const [when, setWhen] = useState('important')
  const [size, setSize] = useState('standard')
  return (
    <Board>
      <PageHeader title="通知" width="full" />
      <div className="px-8 pb-8">
        <h3 className="mb-2 text-aux font-semibold text-ink-fg-2">新邮件</h3>
        <Surface padding="none" className="divide-y divide-[var(--hairline)]">
          <Row label="收到新邮件时提醒" helper="在屏幕右上角显示" htmlFor="g-mail">
            <Switch
              id="g-mail"
              checked={on.mail}
              onCheckedChange={(mail) => setOn({ ...on, mail })}
            />
          </Row>
          <Row label="提醒哪些邮件">
            <Select value={when} onValueChange={setWhen}>
              <SelectTrigger className="w-[136px]" aria-label="提醒哪些邮件">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="important">重要及以上</SelectItem>
                <SelectItem value="all">全部</SelectItem>
              </SelectContent>
            </Select>
          </Row>
          <Row label="夜间不提醒" helper="22:00 到第二天 8:00，紧急邮件除外" htmlFor="g-quiet">
            <Switch
              id="g-quiet"
              checked={on.quiet}
              onCheckedChange={(quiet) => setOn({ ...on, quiet })}
            />
          </Row>
        </Surface>
        <h3 className="mb-2 mt-6 text-aux font-semibold text-ink-fg-2">显示</h3>
        <Surface padding="none" className="divide-y divide-[var(--hairline)]">
          <Row label="列表疏密">
            <SegmentedControl
              ariaLabel="列表疏密"
              value={size}
              onChange={setSize}
              options={[
                { value: 'compact', label: '紧凑' },
                { value: 'standard', label: '标准' }
              ]}
            />
          </Row>
          <Row
            label="应用图标上的数字"
            helper={<StatusText tone="fail">系统设置里没有允许</StatusText>}
          >
            <Button variant="outline" size="sm">
              打开系统设置
            </Button>
          </Row>
        </Surface>
      </div>
    </Board>
  )
}

function TaskScene(): React.ReactElement {
  const [open, setOpen] = useState('t2')
  const [done, setDone] = useState(new Set(['t5']))
  const toggle = (id: string): void =>
    setDone((prev) => {
      const next = new Set(prev)
      if (!next.delete(id)) next.add(id)
      return next
    })
  return (
    <Board>
      <PageHeader
        title="新版本发布"
        description="5 件事，完成 1 件"
        width="full"
        actions={
          <Button>
            <PlusIcon size={14} />
            新任务
          </Button>
        }
      />
      <div className="px-4 pb-6">
        {TASKS.map(({ group, tasks }) => (
          <section key={group} className="mb-4 last:mb-0">
            <h3 className="mb-1 px-4 text-aux font-semibold text-ink-fg-2">{group}</h3>
            {tasks.map((task) => (
              <ListRow
                key={task.id}
                selected={task.id === open}
                onOpen={() => setOpen(task.id)}
                leading={
                  <Checkbox
                    aria-label={`完成：${task.title}`}
                    checked={done.has(task.id)}
                    onCheckedChange={() => toggle(task.id)}
                  />
                }
                title={
                  <span className={done.has(task.id) ? 'text-ink-fg-3 line-through' : undefined}>
                    {task.title}
                  </span>
                }
                description={task.source}
                meta={
                  task.late && !done.has(task.id) ? (
                    <StatusText tone="fail">{task.due}</StatusText>
                  ) : (
                    task.due
                  )
                }
                trailing={<Avatar name={task.owner.name} id={task.owner.id} size={24} />}
              />
            ))}
          </section>
        ))}
      </div>
    </Board>
  )
}
