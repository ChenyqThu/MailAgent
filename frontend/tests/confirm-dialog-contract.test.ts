// 危险操作的确认框只有一个：`ui/ConfirmDialog`。它自带 role="alertdialog"、默认焦点在「取消」、
// 请求进行中关不掉；手写的「取消 + 危险确认」弹窗这几样总有漏的。
//
// 检查：弹窗（JSX 祖先里有名字含 Dialog 的元素）里出现 variant 含 destructive 的元素，就算
// 手写的危险确认框。现有的几处记在 KNOWN 里，只许减少：迁到 ConfirmDialog 后从表里删掉。
// 不在弹窗里的行内危险按钮不归这里管。

import { describe, expect, test } from 'vitest'
import ts from 'typescript'

import { listSourceFiles, parseSourceFile } from './helpers/sourceScan'

const EXEMPT: readonly RegExp[] = [
  /^shared\/components\/ui\/(ConfirmDialog|dialog|button)\.tsx$/,
  /^shared\/components\/dev\//
]

/** 还没迁到 ConfirmDialog 的手写危险确认框：文件 → 处数。 */
const KNOWN: Readonly<Record<string, number>> = {
  'shared/components/connectors/ConnectorDetailPane.tsx': 4,
  'shared/components/library/useLibraryFileActions.tsx': 1,
  'shared/components/settings/parts/NotionConnection.tsx': 1,
  'shared/components/settings/tabs/mcp-service/McpKeyModals.tsx': 1
}

type JsxOpening = ts.JsxOpeningElement | ts.JsxSelfClosingElement

function isDestructive(element: JsxOpening): boolean {
  return element.attributes.properties.some(
    (attr) =>
      ts.isJsxAttribute(attr) &&
      attr.name.getText() === 'variant' &&
      attr.initializer !== undefined &&
      attr.initializer.getText().includes('destructive')
  )
}

function insideDialog(element: JsxOpening): boolean {
  for (let node: ts.Node | undefined = element.parent; node; node = node.parent) {
    if (ts.isJsxElement(node) && node.openingElement !== element) {
      if (/Dialog/.test(node.openingElement.tagName.getText())) return true
    }
  }
  return false
}

function countHandRolledConfirms(sf: ts.SourceFile): number {
  let count = 0
  const visit = (node: ts.Node): void => {
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      isDestructive(node) &&
      insideDialog(node)
    ) {
      count += 1
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return count
}

function scan(source: string): number {
  return countHandRolledConfirms(
    ts.createSourceFile('probe.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  )
}

describe('检查本身', () => {
  test('弹窗里的危险按钮算，条件表达式写的 variant 也算', () => {
    expect(
      scan(`const a = (
        <Dialog open><DialogContent><DialogFooter>
          <Button variant="destructive" onClick={go}>删除</Button>
        </DialogFooter></DialogContent></Dialog>
      )`)
    ).toBe(1)
    expect(
      scan(`const a = (
        <DialogContent>
          <Button variant={revoke ? 'destructive' : 'default'}>确定</Button>
        </DialogContent>
      )`)
    ).toBe(1)
  })

  test('不在弹窗里的行内危险按钮、弹窗里的普通按钮都不算', () => {
    expect(scan(`const a = <div><Button variant="destructive">删除</Button></div>`)).toBe(0)
    expect(
      scan(`const a = <DialogContent><Button variant="secondary">取消</Button></DialogContent>`)
    ).toBe(0)
    expect(scan(`const a = <ConfirmDialog open title="删除" confirmLabel="删除" />`)).toBe(0)
  })
})

describe('危险确认框只用 ConfirmDialog', () => {
  const actual: Record<string, number> = {}
  for (const file of listSourceFiles()) {
    if (!file.endsWith('.tsx') || EXEMPT.some((pattern) => pattern.test(file))) continue
    const count = countHandRolledConfirms(parseSourceFile(file))
    if (count > 0) actual[file] = count
  }

  test('没有新增手写的危险确认框（新的请用 ui/ConfirmDialog）', () => {
    const added = Object.entries(actual)
      .filter(([file, count]) => count > (KNOWN[file] ?? 0))
      .map(([file, count]) => `${file}: ${count}（已知 ${KNOWN[file] ?? 0}）`)
    expect(added).toEqual([])
  })

  test('已经迁走的要从 KNOWN 里删掉，表只许减少', () => {
    const stale = Object.entries(KNOWN)
      .filter(([file, count]) => (actual[file] ?? 0) < count)
      .map(([file, count]) => `${file}: 实际 ${actual[file] ?? 0}，表里 ${count}`)
    expect(stale).toEqual([])
  })
})
