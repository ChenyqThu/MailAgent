// eslint-rules/optimistic-hooks.json 是「返回值就是一个乐观 mutation」的 hook 名单：
// `const m = useReplyDismiss()` 之后点一下 `m.mutate()`，界面已经先变了，按钮不需要再转圈。
// lint 规则只看单个文件，认不出别的文件里的 hook 是不是乐观的，所以靠这张名单；这里保证
// 名单和源码一致：导出的 use* 函数直接 `return useOptimisticMutation(...)` 的都在名单里，
// 名单里的也都还是这样写的。换了包装写法（先赋给变量再返回、包进对象）就不算，也不该进名单。

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import ts from 'typescript'

import { FRONTEND_ROOT, listSourceFiles, parseSourceFile } from './helpers/sourceScan'

const LIST_FILE = join(FRONTEND_ROOT, 'eslint-rules/optimistic-hooks.json')

function returnsOptimisticMutation(body: ts.ConciseBody): boolean {
  const isCall = (expr: ts.Expression | undefined): boolean =>
    expr !== undefined &&
    ts.isCallExpression(expr) &&
    ts.isIdentifier(expr.expression) &&
    expr.expression.text === 'useOptimisticMutation'
  if (!ts.isBlock(body)) return isCall(body)
  return body.statements.some((stmt) => ts.isReturnStatement(stmt) && isCall(stmt.expression))
}

/** 文件里导出的、直接返回 useOptimisticMutation(...) 的 use* 函数名。 */
function optimisticHooksIn(sf: ts.SourceFile): string[] {
  const names: string[] = []
  const exported = (node: ts.Node): boolean =>
    ts.canHaveModifiers(node) &&
    (ts.getModifiers(node) ?? []).some((mod) => mod.kind === ts.SyntaxKind.ExportKeyword)
  for (const stmt of sf.statements) {
    if (ts.isFunctionDeclaration(stmt) && stmt.name && stmt.body && exported(stmt)) {
      if (/^use[A-Z]/.test(stmt.name.text) && returnsOptimisticMutation(stmt.body)) {
        names.push(stmt.name.text)
      }
    }
    if (ts.isVariableStatement(stmt) && exported(stmt)) {
      for (const decl of stmt.declarationList.declarations) {
        const init = decl.initializer
        if (
          ts.isIdentifier(decl.name) &&
          /^use[A-Z]/.test(decl.name.text) &&
          init !== undefined &&
          (ts.isArrowFunction(init) || ts.isFunctionExpression(init)) &&
          returnsOptimisticMutation(init.body)
        ) {
          names.push(decl.name.text)
        }
      }
    }
  }
  return names
}

function scan(source: string): string[] {
  return optimisticHooksIn(
    ts.createSourceFile('probe.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  )
}

describe('检查本身', () => {
  test('导出的 use* 函数直接返回 useOptimisticMutation 才算', () => {
    expect(
      scan(`
        export function useA() { const qc = useQueryClient(); return useOptimisticMutation({}) }
        export const useB = () => useOptimisticMutation({})
        export const useC = () => { return useOptimisticMutation({}) }
      `)
    ).toEqual(['useA', 'useB', 'useC'])
  })

  test('没导出的、包进对象的、普通 useMutation 都不算', () => {
    expect(
      scan(`
        function useLocal() { return useOptimisticMutation({}) }
        export function useWrapped() { const m = useOptimisticMutation({}); return { m } }
        export function usePlain() { return useMutation({}) }
        export function helper() { return useOptimisticMutation({}) }
      `)
    ).toEqual([])
  })
})

describe('optimistic-hooks.json 与源码一致', () => {
  const listed = JSON.parse(readFileSync(LIST_FILE, 'utf-8')) as Record<string, string>
  const actual: Record<string, string> = {}
  const duplicates: string[] = []
  for (const file of listSourceFiles()) {
    for (const name of optimisticHooksIn(parseSourceFile(file))) {
      if (name in actual) duplicates.push(`${name}: ${actual[name]} 与 src/${file}`)
      actual[name] = `src/${file}`
    }
  }

  test('名单按 hook 名记录所在文件，和源码扫出来的完全相同', () => {
    expect(listed).toEqual(actual)
  })

  test('乐观 hook 不重名（lint 规则按名字认）', () => {
    expect(duplicates).toEqual([])
  })
})
