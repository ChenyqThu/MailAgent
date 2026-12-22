import { NOW_S, reply } from '../lib/settings-fixtures'
import { test } from '../lib/test'

test('team', async ({ app }) => {
  const { page } = app
  await app.open('agents')
  await app.capture('general-settings', { narrow: true, tall: true })
  await app.menu('import-menu', page.getByRole('button', { name: '导入或用模板创建' }))
})

test('new-agent', async ({ app }) => {
  const { page } = app
  await app.open('agents')
  await app.pop('new-agent', page.getByRole('button', { name: '新建 Agent' }))
  await app.sub('new-agent-capabilities', page.getByRole('button', { name: /^更多能力/ }))
  await app.sub('new-agent-tools', page.getByText('高级：逐工具微调'))
})

test('custom-agent', async ({ app }) => {
  const { page } = app
  await app.open('agents')
  await app.click(page.getByRole('button', { name: /^Release helper/ }))
  await app.capture('agent-chat')
  await app.click(page.getByRole('tab', { name: '设置' }))
  await app.capture('agent-settings', { tall: true })
})

// 主助手设置页里复用设置页组件的部分是身份与记忆文档。
test('main-assistant', async ({ app, page }) => {
  await reply(page, '/api/agent/profile/history', {
    history: [1, 2].map((id) => ({
      id,
      docName: 'soul',
      oldHash: null,
      newHash: `sample-hash-${id}`,
      changedBy: 'user',
      sessionId: null,
      messageId: null,
      createdAt: NOW_S - id * 3600,
      content: 'Keep answers short and direct.'
    }))
  })
  await app.open('agents')
  const soul = page.getByRole('button', { name: /^SOUL/ })
  await app.click(soul)
  await app.capture('main-doc', { tall: true })
  await app.click(page.getByRole('button', { name: '版本历史' }))
  await app.capture('main-doc-history', { tall: true })
  await app.click(page.getByRole('button', { name: '编辑' }))
  await app.capture('main-doc-editing', { tall: true })
  await app.click(page.getByRole('button', { name: /^MEMORY/ }))
  await app.capture('main-memory-doc', { tall: true })
})
