import { useRef, useState, type ReactNode } from 'react'

import { AnimatedBadge } from '@shared/components/ui/animated-badge'
import { Button, type ButtonProps } from '@shared/components/ui/button'
import { Checkbox } from '@shared/components/ui/checkbox'
import { Disclosure } from '@shared/components/ui/Disclosure'
import { DotMatrix } from '@shared/components/ui/DotMatrix'
import { DragReorderList } from '@shared/components/ui/DragReorderList'
import { FileTree } from '@shared/components/ui/FileTree'
import { Input } from '@shared/components/ui/input'
import { Kbd } from '@shared/components/ui/Kbd'
import { Label } from '@shared/components/ui/label'
import { Loader } from '@shared/components/ui/loader'
import { NumberTicker } from '@shared/components/ui/number-ticker'
import { OverflowMenu } from '@shared/components/ui/OverflowMenu'
import { RadioGroup, RadioGroupItem } from '@shared/components/ui/radio-group'
import { SectionAnchorNav } from '@shared/components/ui/section-anchor-nav'
import { SegmentedControl } from '@shared/components/ui/segmented'
import { Select, SelectTrigger, SelectValue } from '@shared/components/ui/select'
import { Separator } from '@shared/components/ui/separator'
import { SharedLayoutBg } from '@shared/components/ui/SharedLayoutBg'
import { Slider } from '@shared/components/ui/slider'
import { SortableBoard } from '@shared/components/ui/SortableBoard'
import { Sparkline } from '@shared/components/ui/sparkline'
import { StatefulButton } from '@shared/components/ui/stateful-button'
import { SuggestRow } from '@shared/components/ui/suggest-row'
import { Switch } from '@shared/components/ui/switch'
import { Tabs, TabsList, TabsTrigger } from '@shared/components/ui/tabs'

import { Board, Cell, Forced, Specimen } from './kit'
import type { Settings } from './look'
import { FrameBox } from './Scenes'

const noop = (): void => {}
const LONG_ZH = '把上周访谈里提到的三个问题分别建成任务'

const VARIANTS: Array<[NonNullable<ButtonProps['variant']>, string]> = [
  ['default', '发送'],
  ['secondary', '存草稿'],
  ['outline', '选择文件'],
  ['ghost', '取消'],
  ['destructive', '删除'],
  ['link', '查看全部']
]

/** 同一个控件的默认、悬停、聚焦、按下、置灰。 */
function States({
  render,
  on,
  press = true,
  disabled = true
}: {
  render: (disabled: boolean) => ReactNode
  on?: string
  press?: boolean
  /** 组件没有置灰这个状态时传 false。 */
  disabled?: boolean
}): React.ReactElement {
  return (
    <>
      <Cell label="默认">{render(false)}</Cell>
      <Cell label="悬停">
        <Forced state="hover" on={on}>
          {render(false)}
        </Forced>
      </Cell>
      <Cell label="聚焦">
        <Forced state="focus" on={on}>
          {render(false)}
        </Forced>
      </Cell>
      {press && (
        <Cell label="按下">
          <Forced state="press" on={on}>
            {render(false)}
          </Forced>
        </Cell>
      )}
      {disabled && <Cell label="置灰">{render(true)}</Cell>}
    </>
  )
}

export function ExistingStates({ settings }: { settings: Settings }): React.ReactElement {
  return (
    <>
      <h3 className="mb-3 mt-10 text-body font-medium text-ink-fg">按钮和输入</h3>
      <Board>
        {VARIANTS.map(([variant, label]) => (
          <Specimen key={variant} name={`Button ${variant}`}>
            <States
              render={(disabled) => (
                <Button variant={variant} disabled={disabled}>
                  {label}
                </Button>
              )}
            />
            <Cell label="进行中">
              <Button variant={variant} pending>
                {label}
              </Button>
            </Cell>
          </Specimen>
        ))}
        <Specimen name="Button size" tall>
          <Cell label="28">
            <Button size="sm">发送</Button>
          </Cell>
          <Cell label="32">
            <Button>发送</Button>
          </Cell>
          <Cell label="36">
            <Button size="lg">发送</Button>
          </Cell>
          <Cell label="超长中文">
            <Button variant="outline">{LONG_ZH}</Button>
          </Cell>
          <Cell label="超长英文">
            <Button variant="outline">Create a task for each reported issue</Button>
          </Cell>
        </Specimen>
        <Specimen name="StatefulButton" tall>
          {(
            [
              ['idle', '默认'],
              ['loading', '进行中'],
              ['success', '完成'],
              ['error', '出错']
            ] as const
          ).map(([state, label]) => (
            <Cell key={state} label={label}>
              <StatefulButton
                state={state}
                loadingText="正在测试"
                successText="连接正常"
                errorText="连不上"
              >
                测试连接
              </StatefulButton>
            </Cell>
          ))}
        </Specimen>
        <Specimen name="Input">
          <States
            press={false}
            render={(disabled) => (
              <Input
                className="w-[150px]"
                placeholder="名称"
                aria-label="名称"
                disabled={disabled}
              />
            )}
          />
          <Cell label="已填">
            <Input className="w-[150px]" defaultValue="合同和报价" aria-label="名称" />
          </Cell>
          <Cell label="超长">
            <Input className="w-[150px]" defaultValue={LONG_ZH} aria-label="名称" />
          </Cell>
        </Specimen>
        <Specimen name="Select">
          <States
            press={false}
            render={(disabled) => (
              <Select value="" disabled={disabled}>
                <SelectTrigger className="w-[150px]" aria-label="时间范围">
                  <SelectValue placeholder="时间范围" />
                </SelectTrigger>
              </Select>
            )}
          />
          <div className="w-[260px]">
            <FrameBox name="select" title="展开的下拉选择" height={270} settings={settings} />
          </div>
        </Specimen>
        <Specimen name="Label">
          <Cell label="默认">
            <Label>显示名称</Label>
          </Cell>
        </Specimen>
      </Board>

      <h3 className="mb-3 mt-10 text-body font-medium text-ink-fg">开关和选择</h3>
      <Board>
        <Specimen name="Checkbox">
          <States
            on="input"
            press={false}
            render={(disabled) => (
              <Checkbox
                aria-label="选择"
                checked={false}
                disabled={disabled}
                onCheckedChange={noop}
              />
            )}
          />
          <Cell label="选中">
            <Checkbox aria-label="选择" checked onCheckedChange={noop} />
          </Cell>
          <Cell label="部分选中">
            <Checkbox aria-label="选择" checked={false} indeterminate onCheckedChange={noop} />
          </Cell>
          <Cell label="选中且置灰">
            <Checkbox aria-label="选择" checked disabled onCheckedChange={noop} />
          </Cell>
        </Specimen>
        <Specimen name="Switch">
          <States
            press={false}
            render={(disabled) => <Switch aria-label="提醒" disabled={disabled} checked={false} />}
          />
          <Cell label="打开">
            <Switch aria-label="提醒" checked />
          </Cell>
          <Cell label="打开且置灰">
            <Switch aria-label="提醒" checked disabled />
          </Cell>
        </Specimen>
        <Specimen name="RadioGroup">
          <States
            on="button"
            press={false}
            render={(disabled) => (
              <RadioGroup value="" disabled={disabled} aria-label="档位">
                <RadioGroupItem value="a" aria-label="主动" />
              </RadioGroup>
            )}
          />
          <Cell label="选中">
            <RadioGroup value="a" aria-label="档位">
              <RadioGroupItem value="a" aria-label="主动" />
            </RadioGroup>
          </Cell>
        </Specimen>
        <Specimen name="SegmentedControl">
          <Segments />
        </Specimen>
        <Specimen name="Tabs">
          <TabsDemo />
        </Specimen>
        <Specimen name="Slider">
          <Cell label="默认">
            <Slider className="w-[180px]" defaultValue={[40]} aria-label="字号" />
          </Cell>
          <Cell label="聚焦">
            <Forced state="focus" on="[role=slider]">
              <Slider className="w-[180px]" defaultValue={[40]} aria-label="字号" />
            </Forced>
          </Cell>
          <Cell label="置灰">
            <Slider className="w-[180px]" defaultValue={[40]} disabled aria-label="字号" />
          </Cell>
        </Specimen>
      </Board>

      <h3 className="mb-3 mt-10 text-body font-medium text-ink-fg">浮层</h3>
      <Board>
        <Specimen name="OverflowMenu">
          <States
            disabled={false}
            render={() => (
              <OverflowMenu
                portal
                items={[{ kind: 'action', id: 'a', label: '归档', onSelect: noop }]}
              />
            )}
            on="button"
          />
        </Specimen>
        <Specimen name="Popmenu">
          <div className="w-[320px]">
            <FrameBox name="menu-kinds" title="菜单的各种项" height={330} settings={settings} />
          </div>
        </Specimen>
        <Specimen name="Dialog">
          <div className="w-full max-w-[560px]">
            <FrameBox name="dialog" title="弹窗" height={300} settings={settings} />
          </div>
        </Specimen>
        <Specimen name="Drawer">
          <div className="w-full max-w-[560px]">
            <FrameBox name="drawer" title="抽屉" height={220} settings={settings} />
          </div>
        </Specimen>
        <Specimen name="Popover, Tooltip">
          <div className="w-[320px]">
            <FrameBox name="float" title="气泡和提示" height={230} settings={settings} />
          </div>
        </Specimen>
      </Board>

      <h3 className="mb-3 mt-10 text-body font-medium text-ink-fg">状态和内容</h3>
      <Board>
        <Specimen name="AnimatedBadge">
          {(
            [
              ['neutral', '未开始'],
              ['info', '排队中'],
              ['loading', '进行中'],
              ['success', '完成'],
              ['warning', '留意'],
              ['danger', '出错']
            ] as const
          ).map(([status, label]) => (
            <Cell key={status} label={label}>
              <AnimatedBadge status={status}>{label}</AnimatedBadge>
            </Cell>
          ))}
        </Specimen>
        <Specimen name="Loader">
          {(
            [
              ['spinner', '转圈'],
              ['dots', '圆点'],
              ['bars', '竖条'],
              ['dot-matrix', '点阵']
            ] as const
          ).map(([variant, label]) => (
            <Cell key={variant} label={label}>
              <Loader variant={variant} size={20} />
            </Cell>
          ))}
        </Specimen>
        <Specimen name="DotMatrix">
          {(
            [
              ['idle', '空闲'],
              ['thinking', '思考'],
              ['searching', '搜索'],
              ['waiting', '等待'],
              ['success', '完成'],
              ['error', '出错']
            ] as const
          ).map(([state, label]) => (
            <Cell key={state} label={label}>
              <DotMatrix state={state} />
            </Cell>
          ))}
        </Specimen>
        <Specimen name="SuggestRow">
          <Cell label="默认" wide>
            <SuggestRow
              className="w-full"
              label="建议"
              value="周四下午三点前回复林越"
              adoptLabel="采用"
              ignoreLabel="忽略"
              onAdopt={noop}
              onIgnore={noop}
            />
          </Cell>
          <Cell label="进行中" wide>
            <SuggestRow
              className="w-full"
              busy
              label="建议"
              value="周四下午三点前回复林越"
              adoptLabel="采用"
              ignoreLabel="忽略"
              onAdopt={noop}
              onIgnore={noop}
            />
          </Cell>
        </Specimen>
        <Specimen name="Disclosure">
          <Cell label="收起">
            <Disclosure className="py-1.5" title="更多选项">
              内容
            </Disclosure>
          </Cell>
          <Cell label="展开">
            <Disclosure className="py-1.5" title="更多选项" defaultOpen>
              <span className="text-aux text-ink-fg-2">展开以后的内容</span>
            </Disclosure>
          </Cell>
        </Specimen>
        <Specimen name="Kbd">
          <Cell label="快捷键">
            <Kbd keys="⌘K" />
          </Cell>
        </Specimen>
        <Specimen name="Sparkline">
          <Cell label="有数据">
            <Sparkline points={[2, 5, 3, 8, 6, 9, 7]} className="text-coral" />
          </Cell>
          <Cell label="没有数据">
            <Sparkline points={[]} className="text-ink-fg-3" />
          </Cell>
        </Specimen>
        <Specimen name="NumberTicker">
          <Cell label="默认">
            <NumberTicker value={1284} />
          </Cell>
        </Specimen>
        <Specimen name="Separator">
          <Cell label="横线">
            <Separator className="w-[180px]" />
          </Cell>
        </Specimen>
      </Board>

      <h3 className="mb-3 mt-10 text-body font-medium text-ink-fg">列表和导航</h3>
      <Board>
        <Specimen name="FileTree">
          <div className="w-[280px]">
            <FileTree
              ariaLabel="资料"
              defaultValue="b"
              defaultExpandedIds={['a']}
              nodes={[
                {
                  value: 'a',
                  name: '合同',
                  type: 'folder',
                  children: [
                    { value: 'b', name: '报价单第三版.pdf', type: 'file' },
                    { value: 'c', name: '服务范围说明，含附件和历史版本.docx', type: 'file' }
                  ]
                },
                { value: 'd', name: '访谈', type: 'folder', children: [] }
              ]}
            />
          </div>
        </Specimen>
        <Specimen name="DragReorderList">
          <div className="w-[320px]">
            <DragReorderList
              defaultItems={[
                { id: 'a', label: '收件箱' },
                { id: 'b', label: '合同和报价' },
                { id: 'c', label: '访谈' }
              ]}
            />
          </div>
        </Specimen>
        <Specimen name="SortableBoard">
          <div className="w-full">
            <BoardDemo />
          </div>
        </Specimen>
        <Specimen name="SharedLayoutBg">
          <SharedLayoutBg className="w-[180px] text-aux text-ink-fg" activeIndex={1} inset={0}>
            <span className="px-3 py-1.5">邮件</span>
            <span className="px-3 py-1.5">日历</span>
            <span className="px-3 py-1.5">事项</span>
          </SharedLayoutBg>
        </Specimen>
        <Specimen name="SectionAnchorNav">
          <AnchorDemo />
        </Specimen>
      </Board>
    </>
  )
}

function Segments(): React.ReactElement {
  const [value, setValue] = useState('b')
  const options = [
    { value: 'a', label: '列表' },
    { value: 'b', label: '看板' },
    { value: 'c', label: '日历' }
  ]
  return (
    <>
      <Cell label="默认">
        <SegmentedControl ariaLabel="视图" value={value} onChange={setValue} options={options} />
      </Cell>
      <Cell label="悬停在没选的一段">
        <Forced state="hover" on="button">
          <SegmentedControl ariaLabel="视图" value="b" onChange={noop} options={options} />
        </Forced>
      </Cell>
      <Cell label="小号">
        <SegmentedControl
          ariaLabel="视图"
          size="sm"
          value={value}
          onChange={setValue}
          options={options}
        />
      </Cell>
      <Cell label="强调">
        <SegmentedControl
          ariaLabel="视图"
          tone="accent"
          value={value}
          onChange={setValue}
          options={options}
        />
      </Cell>
    </>
  )
}

function TabsDemo(): React.ReactElement {
  return (
    <>
      <Cell label="横排">
        <Tabs defaultValue="a">
          <TabsList>
            <TabsTrigger value="a">概要</TabsTrigger>
            <TabsTrigger value="b">任务</TabsTrigger>
            <TabsTrigger value="c" disabled>
              文件
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </Cell>
      <Cell label="竖排">
        <Tabs defaultValue="a" orientation="vertical" className="w-[160px]">
          <TabsList className="w-full">
            <TabsTrigger value="a">通用</TabsTrigger>
            <TabsTrigger value="b">通知</TabsTrigger>
          </TabsList>
        </Tabs>
      </Cell>
    </>
  )
}

function BoardDemo(): React.ReactElement {
  const [groups, setGroups] = useState([
    { id: 'todo', items: ['核对折扣条款', '整理访谈记录'] },
    { id: 'done', items: ['订三号会议室'] }
  ])
  return (
    <SortableBoard
      groups={groups}
      getItemId={(item) => item}
      onReorder={(order) =>
        setGroups(order.map((group) => ({ id: group.id, items: [...group.itemIds] })))
      }
      renderGroup={({ group, children, headerRef }) => (
        <section className="mb-4 last:mb-0">
          <h4 ref={headerRef} className="mb-2 text-aux font-semibold text-ink-fg-2">
            {group.id === 'todo' ? '没做完' : '已完成'}
          </h4>
          {children}
        </section>
      )}
      renderItem={(item, { handleProps }) => (
        <button
          type="button"
          className="w-full rounded-[var(--r-ctl)] bg-[var(--surface-card)] px-3 py-2 text-left text-body text-ink-fg"
          {...handleProps}
        >
          {item}
        </button>
      )}
    />
  )
}

function AnchorDemo(): React.ReactElement {
  const scroller = useRef<HTMLDivElement>(null)
  const items = [
    { id: 'g-anchor-1', label: '账户' },
    { id: 'g-anchor-2', label: '签名' },
    { id: 'g-anchor-3', label: '自动回复' }
  ]
  return (
    <div className="flex w-full max-w-[440px] gap-6">
      <SectionAnchorNav
        className="w-[120px] shrink-0"
        ariaLabel="本页内容"
        items={items}
        scrollContainerRef={scroller}
      />
      <div ref={scroller} className="h-[120px] flex-1 overflow-y-auto">
        {items.map((item) => (
          <div key={item.id} id={item.id} className="h-[90px] text-aux text-ink-fg-2">
            {item.label}
          </div>
        ))}
      </div>
    </div>
  )
}
