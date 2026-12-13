// 读取态门禁：读取中、失败、内容可能过期都不能显示成空、0 或默认值。
//
// 扫描器（tests/helpers/queryStateScan.ts）按类型找出每个「查询结果」变量，做三项检查：
//   A  读了 data、从不看失败，并且把 data 的回退值渲染了出来；
//   C  看了失败，却没把「还在读」单独区分出来；
//   D  回退值的条数当成数量显示，路径上没有任何状态判断。
// A 只在回退值确实渲染出来时才报：单是「读了 data 没看失败」的变量里，大多数是读不到就不
// 显示的增强型读取，不是问题。
//
// 现有的违例按文件记在 queryStateGate.baseline.json 里，只许减少：
//   · 新写的读取不能有违例。读取确实可有可无时，在 useQuery 选项里写
//     `meta: { optional: '理由' }`；其余豁免写法见扫描器文件头。
//   · 修掉一处后，把基线里对应的数字改小（到 0 就删掉这一行），否则本测试也会失败。
// 新代码优先用 useQueryView + QueryBoundary，计数用 knownCount，天然不会命中这三项。

import { readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, expect, test } from 'vitest'
import ts from 'typescript'

import {
  scanQueryStates,
  type QueryStateCheck,
  type QueryStateFinding
} from '../helpers/queryStateScan'
import { FRONTEND_ROOT, SRC_ROOT } from '../helpers/sourceScan'

type Baseline = Record<QueryStateCheck, Record<string, number>>

const CHECKS: readonly QueryStateCheck[] = ['A', 'C', 'D']
const BASELINE_FILE = join(FRONTEND_ROOT, 'tests/shared/queryStateGate.baseline.json')
const EXCLUDED = /(^|\/)(mockups|__tests__)\//

const PRELUDE = `
interface QueryResult<T> {
  data: T | undefined
  error: unknown
  isError: boolean
  isPending: boolean
  isLoading: boolean
  isFetching: boolean
  status: string
  refetch(): void
}
interface Rows { length: number; map(fn: (row: string) => unknown): unknown }
declare function useQuery<T>(options: { queryKey: unknown; meta?: object }): QueryResult<T>
declare function useMutation(options: object): { data: unknown; isError: boolean; isPending: boolean; mutate(): void }
declare function useMemo<T>(fn: () => T, deps: unknown): T
declare function t(key: string, options?: object): string
declare function pick(rows: unknown): void
declare const EMPTY: Rows
declare namespace JSX { interface IntrinsicElements { [tag: string]: any } }
`

/** 用一份自带类型声明的片段跑扫描器，返回「检查 变量名」。 */
function scanSnippet(body: string): string[] {
  const fileName = '/probe.tsx'
  const sf = ts.createSourceFile(
    fileName,
    `${PRELUDE}\nfunction Probe(props: { id: number }) {\n${body}\n}\n`,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX
  )
  const host: ts.CompilerHost = {
    getSourceFile: (name) => (name === fileName ? sf : undefined),
    getDefaultLibFileName: () => 'lib.d.ts',
    writeFile: () => {},
    getCurrentDirectory: () => '/',
    getCanonicalFileName: (name) => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    fileExists: (name) => name === fileName,
    readFile: () => undefined
  }
  const program = ts.createProgram({
    rootNames: [fileName],
    options: { noLib: true, noEmit: true, strict: true, jsx: ts.JsxEmit.Preserve },
    host
  })
  return scanQueryStates(sf, 'probe.tsx', program.getTypeChecker()).map(
    (finding) => `${finding.check} ${finding.name}`
  )
}

const QUERY = `const q = useQuery<Rows>({ queryKey: 1 })`

describe('检查 A：读了 data、不看失败，还把回退值渲染出来', () => {
  test('空列表回退直接渲染', () => {
    expect(
      scanSnippet(`${QUERY}\nreturn <ul>{(q.data ?? []).map((r) => <li>{r}</li>)}</ul>`)
    ).toEqual(['A q'])
    expect(
      scanSnippet(
        `const { data = EMPTY } = useQuery<Rows>({ queryKey: 1 })\nreturn <List rows={data} />`
      )
    ).toEqual(['A { data = EMPTY }'])
  })

  test('回退值经变量、useMemo 再进渲染也算；默认值参与渲染判断也算', () => {
    expect(
      scanSnippet(
        `${QUERY}\nconst rows = useMemo(() => pick(q.data ?? []), [q.data])\nreturn <List items={rows} loading={q.isPending} />`
      )
    ).toEqual(['A q'])
    expect(
      scanSnippet(
        `const q = useQuery<{ kind: string }>({ queryKey: 1 })\nconst kind = q.data?.kind ?? 'builtin'\nreturn <div>{kind === 'builtin' && <p />}</div>`
      )
    ).toEqual(['A q'])
  })

  test('看了失败、或者回退值没进渲染，就不报', () => {
    expect(
      scanSnippet(
        `${QUERY}\nif (q.isPending) return <Loading />\nif (q.isError) return <Failed />\nreturn <ul>{(q.data ?? []).map((r) => <li>{r}</li>)}</ul>`
      )
    ).toEqual([])
    // 只在事件处理里用。
    expect(scanSnippet(`${QUERY}\nreturn <button onClick={() => pick(q.data ?? [])} />`)).toEqual(
      []
    )
    // 回退成 null 是在说「还不知道」。
    expect(
      scanSnippet(`${QUERY}\nconst rows = q.data ?? null\nreturn <List rows={rows} />`)
    ).toEqual([])
  })

  test('豁免：meta.optional、query-optional 注释、整体交给别处、布尔开关、mutation', () => {
    const render = `return <ul>{(q.data ?? []).map((r) => <li>{r}</li>)}</ul>`
    expect(
      scanSnippet(
        `const q = useQuery<Rows>({ queryKey: 1, meta: { optional: '只是补充信息，读不到就不显示' } })\n${render}`
      )
    ).toEqual([])
    expect(scanSnippet(`// query-optional: 只是补充信息\n${QUERY}\n${render}`)).toEqual([])
    // 没写理由的不算豁免。
    expect(scanSnippet(`// query-optional:\n${QUERY}\n${render}`)).toEqual(['A q'])
    expect(scanSnippet(`${QUERY}\nreturn <Child query={q} rows={q.data ?? []} />`)).toEqual([])
    expect(
      scanSnippet(
        `const flag = useQuery<boolean>({ queryKey: 1 })\nreturn <div>{(flag.data ?? false) && <p />}</div>`
      )
    ).toEqual([])
    expect(
      scanSnippet(`const m = useMutation({})\nreturn <div>{(m.data ?? 'x') === 'x' && <p />}</div>`)
    ).toEqual([])
  })
})

describe('检查 C：看了失败，没区分读取中', () => {
  const failedOnly = `const failed = q.isError && q.data === undefined\nreturn failed ? <Failed /> : <List rows={q.data ?? []} />`

  test('只判断「失败且无数据」：读取中会落进空列表', () => {
    expect(scanSnippet(`${QUERY}\n${failedOnly}`)).toEqual(['C q'])
  })

  test('读过读取中状态、或者单独判断过 data 有没有值，就不报', () => {
    expect(scanSnippet(`${QUERY}\nif (q.isPending) return <Loading />\n${failedOnly}`)).toEqual([])
    expect(
      scanSnippet(
        `${QUERY}\nif (q.data === undefined && !q.isError) return <Loading />\n${failedOnly}`
      )
    ).toEqual([])
    expect(
      scanSnippet(`${QUERY}\nconst rows = q.data\nif (!rows) return <Loading />\n${failedOnly}`)
    ).toEqual([])
  })

  test('豁免：query-pending-ok 注释', () => {
    expect(
      scanSnippet(`// query-pending-ok: initialData 保证有值\n${QUERY}\n${failedOnly}`)
    ).toEqual([])
  })
})

describe('检查 D：回退值的条数当数量显示', () => {
  // 别处看过失败和读取中（所以不归 A、C），但显示条数的那条路径上没看。
  const head = `${QUERY}\nconst rows = q.data ?? []\nconst failed = q.isError\npick(q.isFetched)`

  test('没有任何状态判断就显示条数', () => {
    expect(scanSnippet(`${head}\nreturn <h2>{rows.length}</h2>`)).toEqual(['D q'])
    expect(scanSnippet(`${head}\nreturn <h2>{t('x.count', { count: rows.length })}</h2>`)).toEqual([
      'D q'
    ])
    expect(scanSnippet(`${head}\nreturn <Head count={q.data?.length ?? 0} />`)).toEqual(['D q'])
    expect(scanSnippet(`${head}\nconst total = rows.length\nreturn <h2>{total}</h2>`)).toEqual([
      'D q'
    ])
  })

  test('路径上看过状态就不报', () => {
    expect(scanSnippet(`${head}\nreturn <h2>{q.isPending ? '…' : rows.length}</h2>`)).toEqual([])
    expect(
      scanSnippet(`${head}\nif (q.isPending) return null\nreturn <h2>{rows.length}</h2>`)
    ).toEqual([])
    expect(
      scanSnippet(`${head}\nreturn <Head count={q.data ? rows.length : undefined} />`)
    ).toEqual([])
    expect(
      scanSnippet(`${head}\nreturn <Head count={rows.length} loading={q.isLoading} />`)
    ).toEqual([])
    expect(
      scanSnippet(`${head}\nreturn <div>{failed ? null : <h2>{rows.length}</h2>}</div>`)
    ).toEqual([])
  })

  test('条数只用来做判断、或者回退成 null，不算显示', () => {
    expect(scanSnippet(`${head}\nreturn <div>{rows.length > 0 && <List />}</div>`)).toEqual([])
    expect(scanSnippet(`${head}\nreturn <Head count={q.data?.length ?? null} />`)).toEqual([])
  })

  test('豁免：query-count-ok 注释', () => {
    expect(
      scanSnippet(
        `${head}\nreturn (\n<div>\n{/* query-count-ok: 外层已经按状态分支 */}\n<h2>{rows.length}</h2>\n</div>\n)`
      )
    ).toEqual([])
  })
})

describe('读取态门禁', () => {
  const config = ts.readConfigFile(join(FRONTEND_ROOT, 'tsconfig.web.json'), ts.sys.readFile)
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, FRONTEND_ROOT)
  const program = ts.createProgram({
    rootNames: parsed.fileNames,
    options: { ...parsed.options, noEmit: true, composite: false, incremental: false }
  })
  const checker = program.getTypeChecker()
  const findings: QueryStateFinding[] = []
  for (const sf of program.getSourceFiles()) {
    if (sf.isDeclarationFile || !sf.fileName.startsWith(SRC_ROOT)) continue
    const file = relative(SRC_ROOT, sf.fileName).split('\\').join('/')
    if (EXCLUDED.test(file)) continue
    findings.push(...scanQueryStates(sf, file, checker))
  }
  const baseline = JSON.parse(readFileSync(BASELINE_FILE, 'utf-8')) as Baseline

  test('扫到了查询（程序建起来了，类型也解析了）', () => {
    expect(program.getSourceFiles().length).toBeGreaterThan(500)
    expect(findings.length).toBeGreaterThan(0)
  })

  test.each(CHECKS)('检查 %s：没有新增违例', (check) => {
    const added = findings
      .filter((finding) => finding.check === check)
      .reduce<Record<string, number[]>>((byFile, finding) => {
        ;(byFile[finding.file] ??= []).push(finding.line)
        return byFile
      }, {})
    const over = Object.entries(added)
      .filter(([file, lines]) => lines.length > (baseline[check][file] ?? 0))
      .map(
        ([file, lines]) =>
          `${file}: ${lines.length} 处（基线 ${baseline[check][file] ?? 0}），在第 ${lines.join('、')} 行`
      )
    expect(over).toEqual([])
  })

  test.each(CHECKS)('检查 %s：修掉的要从基线里减掉，基线只许减少', (check) => {
    const counts: Record<string, number> = {}
    for (const finding of findings) {
      if (finding.check === check) counts[finding.file] = (counts[finding.file] ?? 0) + 1
    }
    const stale = Object.entries(baseline[check])
      .filter(([file, count]) => (counts[file] ?? 0) < count)
      .map(([file, count]) => `${file}: 实际 ${counts[file] ?? 0}，基线 ${count}`)
    expect(stale).toEqual([])
  })
})
