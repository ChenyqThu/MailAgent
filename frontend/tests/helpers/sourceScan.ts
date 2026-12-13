// 按源码结构做检查的测试共用：列出 src 下的源码文件、解析成 AST。

import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import ts from 'typescript'

export const FRONTEND_ROOT = resolve(__dirname, '../..')
export const SRC_ROOT = join(FRONTEND_ROOT, 'src')

/** src 下全部 .ts / .tsx（不含 .d.ts），路径相对 src，用正斜杠，按字母序。 */
export function listSourceFiles(dir: string = SRC_ROOT): string[] {
  const out: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...listSourceFiles(full))
    else if (/\.tsx?$/.test(entry.name) && !entry.name.endsWith('.d.ts')) {
      out.push(relative(SRC_ROOT, full).split('\\').join('/'))
    }
  }
  return out.sort()
}

/** `file` 相对 src。 */
export function parseSourceFile(file: string): ts.SourceFile {
  return ts.createSourceFile(
    file,
    readFileSync(join(SRC_ROOT, file), 'utf-8'),
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS
  )
}

export function lineOf(node: ts.Node): number {
  return node.getSourceFile().getLineAndCharacterOfPosition(node.getStart()).line + 1
}
