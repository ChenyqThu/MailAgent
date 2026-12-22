import type { FullResult, Reporter, TestCase } from '@playwright/test/reporter'

/** 跑完后把控件差异汇总打出来。 */
export default class ControlDiffReporter implements Reporter {
  private readonly lines = new Set<string>()

  onTestEnd(test: TestCase): void {
    for (const note of test.annotations) {
      if (note.type === 'control-diff' && note.description) this.lines.add(note.description)
    }
  }

  onEnd(result: FullResult): void {
    const summary = this.lines.size
      ? `控件差异 ${this.lines.size} 条：\n${[...this.lines]
          .sort()
          .map((l) => `  ${l}`)
          .join('\n')}`
      : '控件清单没有差异。'
    console.log(`\n${summary}`)
    if (result.status !== 'passed') {
      console.log(
        '截图差异见报告：pnpm exec playwright show-report tests/ui-baseline/.output/report'
      )
    }
  }
}
