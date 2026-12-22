// 小窗口里的内容：真实的菜单、弹窗、抽屉，一直开着。

import { useRef } from 'react'

import { ConfirmDialog } from '@shared/components/ui/ConfirmDialog'
import { Button } from '@shared/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@shared/components/ui/dialog'
import { Drawer } from '@shared/components/ui/drawer'
import { Input } from '@shared/components/ui/input'
import { Label } from '@shared/components/ui/label'
import { Popmenu, type PopmenuItem } from '@shared/components/ui/Popmenu'
import { Popover, PopoverAnchor, PopoverContent } from '@shared/components/ui/popover'
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectSeparator,
  SelectTrigger,
  SelectValue
} from '@shared/components/ui/select'
import { Tooltip, TooltipContent, TooltipTrigger } from '@shared/components/ui/tooltip'

import { MAILS } from './data'
import { MailRow } from './MailRow'

const noop = (): void => {}

const MENU: PopmenuItem[] = [
  { kind: 'action', id: 'reply', label: '回复', onSelect: noop },
  { kind: 'action', id: 'forward', label: '转发', onSelect: noop },
  { kind: 'separator', id: 's1' },
  { kind: 'action', id: 'flag', label: '标旗', onSelect: noop },
  { kind: 'action', id: 'unread', label: '标为未读', onSelect: noop },
  { kind: 'submenu', id: 'move', label: '移到文件夹', items: [] },
  { kind: 'action', id: 'archive', label: '归档', onSelect: noop },
  { kind: 'separator', id: 's2' },
  { kind: 'action', id: 'delete', label: '删除', tone: 'danger', onSelect: noop }
]

const MENU_KINDS: PopmenuItem[] = [
  { kind: 'label', id: 'l1', label: '排序' },
  { kind: 'radio', id: 'r1', label: '按时间', checked: true, onSelect: noop },
  { kind: 'radio', id: 'r2', label: '按发件人', checked: false, onSelect: noop },
  { kind: 'separator', id: 's1' },
  { kind: 'label', id: 'l2', label: '只看' },
  { kind: 'checkbox', id: 'c1', label: '未读', checked: true, count: 12, onToggle: noop },
  { kind: 'checkbox', id: 'c2', label: '有附件', checked: false, count: 3, onToggle: noop },
  { kind: 'action', id: 'a1', label: '不能点的一项', disabled: true, onSelect: noop }
]

export function Frame({ name }: { name: string }): React.ReactElement {
  return (
    <div className="g-board relative h-screen !rounded-none">
      {name === 'menu' && <MenuFrame />}
      {name === 'confirm' && <ConfirmFrame />}
      {name === 'menu-kinds' && (
        <Popmenu
          open
          onClose={noop}
          ariaLabel="排序和筛选"
          items={MENU_KINDS}
          anchorClassName="left-6 top-6"
        />
      )}
      {name === 'dialog' && <DialogFrame />}
      {name === 'drawer' && (
        <Drawer open onOpenChange={noop} width={280} ariaLabel="详情">
          <div className="p-5">
            <h3 className="text-lead font-semibold text-ink-fg">详情</h3>
            <p className="mt-2 text-aux text-ink-fg-2">抽屉从右侧滑出，盖住下面的内容。</p>
          </div>
        </Drawer>
      )}
      {name === 'select' && (
        <div className="w-[200px] p-6">
          <Select open value="b">
            <SelectTrigger aria-label="时间范围">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectGroup>
                <SelectLabel>时间范围</SelectLabel>
                <SelectItem value="a">最近一周</SelectItem>
                <SelectItem value="b">最近一个月</SelectItem>
              </SelectGroup>
              <SelectSeparator />
              <SelectItem value="c">全部</SelectItem>
              <SelectItem value="d" disabled>
                自定义
              </SelectItem>
            </SelectContent>
          </Select>
        </div>
      )}
      {name === 'float' && (
        <div className="flex flex-col items-start gap-24 p-6">
          <Popover open>
            <PopoverAnchor asChild>
              <Button variant="outline" size="sm">
                气泡
              </Button>
            </PopoverAnchor>
            <PopoverContent align="start" onOpenAutoFocus={(e) => e.preventDefault()}>
              <p className="p-3 text-aux text-ink-fg-1">气泡里放一小段内容。</p>
            </PopoverContent>
          </Popover>
          <Tooltip open>
            <TooltipTrigger asChild>
              <Button variant="outline" size="sm">
                提示
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">一行说明</TooltipContent>
          </Tooltip>
        </div>
      )}
    </div>
  )
}

function MailList({ selected }: { selected?: string }): React.ReactElement {
  return (
    <div className="p-1.5">
      {MAILS.slice(0, 4).map((mail) => (
        <MailRow
          key={mail.id}
          mail={mail}
          unread={false}
          selected={mail.id === selected}
          onOpen={noop}
        />
      ))}
    </div>
  )
}

function MenuFrame(): React.ReactElement {
  const anchor = useRef<HTMLSpanElement>(null)
  return (
    <>
      <MailList selected="m2" />
      <span ref={anchor} className="absolute left-[46%] top-[40px]">
        <Popmenu
          open
          onClose={noop}
          ariaLabel="邮件操作"
          items={MENU}
          width={200}
          maxHeight={400}
          anchorClassName="left-0 top-0"
        />
      </span>
    </>
  )
}

function ConfirmFrame(): React.ReactElement {
  return (
    <>
      <MailList />
      <ConfirmDialog
        open
        onOpenChange={noop}
        title="移除这个邮箱？"
        description="本机上的 1,204 封邮件和草稿会一起删除，邮箱服务器上的不受影响。移除后不能撤销。"
        confirmLabel="移除邮箱"
        destructive
        onConfirm={noop}
      />
    </>
  )
}

function DialogFrame(): React.ReactElement {
  return (
    <Dialog open>
      <DialogContent dismiss="free" className="max-w-[360px]">
        <DialogHeader>
          <DialogTitle>重命名文件夹</DialogTitle>
          <DialogDescription>里面的邮件不受影响。</DialogDescription>
        </DialogHeader>
        <div className="grid gap-1.5">
          <Label htmlFor="g-folder">名称</Label>
          <Input id="g-folder" defaultValue="合同和报价" />
        </div>
        <DialogFooter>
          <Button variant="ghost">取消</Button>
          <Button>保存</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
