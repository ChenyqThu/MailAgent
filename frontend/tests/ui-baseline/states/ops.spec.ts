import { test } from '../lib/test'

for (const [name, path] of [
  ['sync-status', 'admin/kanban'],
  ['ai-usage', 'admin/llm']
]) {
  test(name, async ({ app }) => {
    await app.open(path)
    await app.capture(name, { narrow: true, tall: true })
  })
}
