import { useState } from 'react'

import { Hash } from 'lucide-react'

import { FlagIcon, FileTextIcon } from '@shared/components/icons'
import { Avatar } from '@shared/components/ui/Avatar'
import { Button } from '@shared/components/ui/button'
import { Chip } from '@shared/components/ui/Chip'
import { ListRow } from '@shared/components/ui/ListRow'
import { Loader } from '@shared/components/ui/loader'
import { OverflowMenu } from '@shared/components/ui/OverflowMenu'
import { PageHeader } from '@shared/components/ui/PageHeader'
import { StatusText } from '@shared/components/ui/StatusText'
import { Surface } from '@shared/components/ui/Surface'

import { Board, Cell, Forced, Specimen } from './kit'

const noop = (): void => {}
const LONG_ZH = '把上周访谈里提到的安装时间过长、权限说明不清楚和导出失败三个问题分别建成任务'
const LONG_EN = 'Follow up with the regional onboarding team about the outstanding export failures'
const PEOPLE = [
  { name: '林越', id: 'lin.yue@example.com' },
  { name: '周以宁', id: 'zhou.yining@example.com' },
  { name: 'Nora Whitfield', id: 'nora.whitfield@example.com' },
  { name: '何知远', id: 'zhiyuan.he@example.com' }
]
const PHOTO = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 40"><rect width="40" height="40" fill="#8fa8b8"/><circle cx="20" cy="16" r="7" fill="#f1e4d6"/><path d="M6 40a14 14 0 0 1 28 0z" fill="#4d6272"/></svg>'
)}`

export function NewStates(): React.ReactElement {
  return (
    <>
      <h3 className="mb-3 text-body font-medium text-ink-fg">新增的六个</h3>
      <Board>
        <Specimen name="ListRow">
          <Rows />
        </Specimen>
        <Specimen name="Avatar" tall>
          <Cell label="首字">
            <span className="flex items-center gap-2">
              {PEOPLE.map((p) => (
                <Avatar key={p.id} {...p} size={32} />
              ))}
            </span>
          </Cell>
          <Cell label="20 到 40">
            <span className="flex items-center gap-2">
              {[20, 24, 28, 32, 36, 40].map((size) => (
                <Avatar key={size} {...PEOPLE[0]!} size={size} />
              ))}
            </span>
          </Cell>
          <Cell label="图片">
            <Avatar name="陈一帆" src={PHOTO} />
          </Cell>
          <Cell label="图片打不开">
            <Avatar {...PEOPLE[1]!} src="data:image/png;base64,broken" />
          </Cell>
          <Cell label="群组">
            <span className="flex items-center gap-2">
              {[2, 3, 4].map((n) => (
                <Avatar key={n} name="发布小组" members={PEOPLE.slice(0, n)} size={36} />
              ))}
            </span>
          </Cell>
          <Cell label="频道">
            <Avatar name="公告" icon={<Hash />} />
          </Cell>
        </Specimen>
        <Specimen name="StatusText">
          <Cell label="优先级">
            <span className="flex gap-4">
              <StatusText tone="crit">紧急</StatusText>
              <StatusText tone="urg">较急</StatusText>
              <StatusText tone="impt">重要</StatusText>
              <StatusText tone="norm">一般</StatusText>
              <StatusText tone="low">低</StatusText>
            </span>
          </Cell>
          <Cell label="平常">
            <StatusText>已同步</StatusText>
          </Cell>
          <Cell label="进行中">
            <StatusText icon={<Loader size={12} />}>正在整理</StatusText>
          </Cell>
          <Cell label="留意">
            <StatusText tone="warn">授权明天到期</StatusText>
          </Cell>
          <Cell label="出错">
            <StatusText tone="fail">没有发出去</StatusText>
          </Cell>
          <Cell label="超长">
            <span className="flex w-[200px]">
              <StatusText tone="fail">连不上邮箱服务器，5 分钟后会再试一次</StatusText>
            </span>
          </Cell>
        </Specimen>
        <Specimen name="Chip">
          <Chips />
        </Specimen>
        <Specimen name="Surface">
          <Cell label="默认" wide>
            <Surface className="w-full text-body text-ink-fg">一块分组，不描边</Surface>
          </Cell>
          <Cell label="里面是一组行" wide>
            <Surface padding="none" className="w-full">
              <ListRow className="rounded-none" title="会议纪要" meta="昨天" onOpen={noop} />
              <ListRow className="rounded-none" title="访谈记录" meta="周五" onOpen={noop} />
            </Surface>
          </Cell>
        </Specimen>
        <Specimen name="PageHeader">
          <div className="w-full">
            <PageHeader
              className="px-0 pt-0"
              title="群聊"
              description="3 个群，2 个在进行"
              width="full"
              actions={
                <>
                  <OverflowMenu
                    items={[{ kind: 'action', id: 'a', label: '全部标为已读', onSelect: noop }]}
                  />
                  <Button>新建群聊</Button>
                </>
              }
            />
            <PageHeader
              className="px-0 pb-0"
              title={`${LONG_ZH}，并在周五之前给出处理时间和负责人`}
              width="full"
              actions={<Button variant="secondary">导出</Button>}
            />
          </div>
        </Specimen>
      </Board>
    </>
  )
}

function Rows(): React.ReactElement {
  const base = {
    title: '整理访谈记录',
    description: '来自 Nora Whitfield 的邮件',
    meta: '周五',
    leading: <Avatar {...PEOPLE[2]!} size={32} />,
    onOpen: noop
  }
  const more = (
    <OverflowMenu portal items={[{ kind: 'action', id: 'a', label: '归档', onSelect: noop }]} />
  )
  return (
    <>
      <Cell label="默认" wide>
        <ListRow className="w-full" {...base} />
      </Cell>
      <Cell label="悬停，右边换成操作" wide>
        <Forced state="hover">
          <ListRow className="w-full" {...base} actions={more} />
        </Forced>
      </Cell>
      <Cell label="聚焦" wide>
        <Forced state="focus" on="[data-row-main]">
          <ListRow className="w-full" {...base} />
        </Forced>
      </Cell>
      <Cell label="选中" wide>
        <ListRow className="w-full" {...base} selected />
      </Cell>
      <Cell label="未读" wide>
        <ListRow className="w-full" {...base} unread />
      </Cell>
      <Cell label="多选，已勾" wide>
        <ListRow className="w-full" {...base} checked />
      </Cell>
      <Cell label="多选，没勾" wide>
        <ListRow className="w-full" {...base} checked={false} />
      </Cell>
      <Cell label="出错" wide>
        <ListRow
          className="w-full"
          {...base}
          description={<StatusText tone="fail">没有发出去，点开重试</StatusText>}
        />
      </Cell>
      <Cell label="进行中" wide>
        <ListRow
          className="w-full"
          {...base}
          description={<StatusText icon={<Loader size={12} />}>正在整理，已读 12 封</StatusText>}
        />
      </Cell>
      <Cell label="只有一行，带标记" wide>
        <ListRow
          className="w-full"
          title="会议纪要"
          leading={<FileTextIcon size={16} className="text-ink-fg-2" />}
          meta={
            <>
              <FlagIcon size={13} />
              周五
            </>
          }
          onOpen={noop}
        />
      </Cell>
      <Cell label="超长中文" wide>
        <ListRow className="w-full" {...base} title={LONG_ZH} description={LONG_ZH} />
      </Cell>
      <Cell label="超长英文" wide>
        <ListRow className="w-full" {...base} title={LONG_EN} description={LONG_EN} />
      </Cell>
    </>
  )
}

function Chips(): React.ReactElement {
  const [on, setOn] = useState(true)
  return (
    <>
      <Cell label="默认">
        <Chip onClick={noop}>有附件</Chip>
      </Cell>
      <Cell label="悬停">
        <Forced state="hover">
          <Chip onClick={noop}>有附件</Chip>
        </Forced>
      </Cell>
      <Cell label="聚焦">
        <Forced state="focus" on="button">
          <Chip onClick={noop}>有附件</Chip>
        </Forced>
      </Cell>
      <Cell label="选中">
        <Chip pressed={on} onClick={() => setOn(!on)}>
          未读
        </Chip>
      </Cell>
      <Cell label="置灰">
        <Chip disabled onClick={noop}>
          有附件
        </Chip>
      </Cell>
      <Cell label="可移除">
        <Chip onRemove={noop} removeLabel="移除条件：发件人是林越">
          发件人：林越
        </Chip>
      </Cell>
      <Cell label="带头像">
        <Chip
          leading={<Avatar {...PEOPLE[0]!} size={16} />}
          onClick={noop}
          onRemove={noop}
          removeLabel="移除：林越"
        >
          林越
        </Chip>
      </Cell>
      <Cell label="超长">
        <span className="flex w-[200px]">
          <Chip onRemove={noop} removeLabel="移除附加内容">
            {LONG_EN}
          </Chip>
        </span>
      </Cell>
    </>
  )
}
