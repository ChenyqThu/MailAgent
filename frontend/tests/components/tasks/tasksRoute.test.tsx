// @vitest-environment happy-dom
//
// `/tasks?item=` 只用一次：读到就交给任务页，地址里不留，之后刷新或后退不会又被拉回这一条。

import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider
} from '@tanstack/react-router'
import { act, cleanup, render, waitFor } from '@testing-library/react'

import { resetTasksView, useTasksView } from '@shared/components/tasks/tasksStore'

vi.mock('@shared/components/tasks/TasksPage', () => ({ TasksPage: () => <div /> }))
vi.mock('@shared/components/layout/PageFrame', () => ({
  PageFrame: ({ children }: { children: React.ReactNode }) => <>{children}</>
}))
vi.mock('@shared/assistant/modal/AssistantChatDock', () => ({ AssistantChatDock: () => null }))

const { TasksLayout } = await import('@shared/components/tasks/TasksLayout')

beforeEach(resetTasksView)
afterEach(cleanup)

test('打开指定的任务，随后把地址里的编号去掉', async () => {
  const root = createRootRoute()
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({ getParentRoute: () => root, path: '/tasks', component: TasksLayout })
    ]),
    history: createMemoryHistory({ initialEntries: ['/tasks?item=3'] })
  })
  render(<RouterProvider router={router as never} />)
  await waitFor(() => expect(useTasksView.getState().requested).toBe(3))
  await waitFor(() => expect(router.state.location.search).toEqual({}))
  expect(router.history.length).toBe(1)

  act(() => useTasksView.getState().request(null))
  await act(() => router.navigate({ to: '/tasks', search: { item: 3 } } as never))
  expect(useTasksView.getState().requested).toBe(3)
})
