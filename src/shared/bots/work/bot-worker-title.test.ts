import { expect, it } from 'vitest'
import type { BotChatTreeDispatch } from '../chat-tree/bot-chat-tree-model'
import { botWorkspaceTasks } from './bot-worker-title'

const task = (
  id: string,
  startedAt: number,
  title: string,
  worker: Pick<BotChatTreeDispatch, 'workerSessionId' | 'workerPaneKey'>
) => ({
  chatId: 'home',
  dispatch: {
    id,
    chatId: 'home',
    settled: true,
    failed: false,
    // The first task settles last, so only the start order tells which came first.
    at: 100 - startedAt,
    startedAt,
    worktreeId: 'wt',
    title,
    ...worker
  }
})

it.each([
  ['chat', { workerSessionId: 'session', workerPaneKey: 'pane' }],
  ['terminal', { workerPaneKey: 'pane' }]
])("names a workspace by its %s worker's first task, not a follow-up", (_kind, worker) => {
  const placed = [
    task('c', 3, 'One small round', worker),
    task('b', 2, 'Restore split panes', worker),
    task('a', 1, 'Review the plan', { workerPaneKey: 'other' })
  ]
  expect(botWorkspaceTasks(placed)).toEqual({
    'local\0wt': { title: 'Restore split panes', latest: 'One small round' }
  })
})
