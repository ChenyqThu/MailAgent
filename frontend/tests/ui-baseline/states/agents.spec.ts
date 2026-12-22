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
