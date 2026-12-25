import { expect, it } from 'vitest'
import {
  botOthersWorkScope,
  botStatusWorkers,
  readersWorktreeStatus,
  type BotOthersWork
} from './bot-others-work'
import { botNowForReader } from '../bot-now'
import type { BotWorkerRow } from '../work/bot-activity-model'

const others = (fields: Partial<BotOthersWork>): BotOthersWork => ({
  chatIds: [],
  paneKeys: [],
  dispatchIds: [],
  workspaces: [],
  automationIds: [],
  ...fields
})

it('leaves out only the named host’s copy of a workspace id', () => {
  const scope = botOthersWorkScope(
    others({
      workspaces: [
        { key: 'worktree:repo::/w' },
        { key: 'worktree:repo::/s', environmentId: 'env-a' }
      ]
    })
  )
  const workers = [
    { id: 'repo::/w', hostId: undefined },
    { id: 'repo::/w', hostId: 'runtime:env-b' as const },
    { id: 'repo::/s', hostId: 'runtime:env-a' as const },
    { id: 'repo::/s', hostId: 'runtime:env-b' as const }
  ]
  // This computer runs the agent: its own copy and its server env-a's are named.
  expect(botStatusWorkers(workers, (worker) => worker, 'local', scope)).toEqual([
    workers[1],
    workers[3]
  ])
  // A teammate's window reaches the agent's computer (env-b) as a runtime: only that computer's
  // copies are named, an unqualified row taken as its own.
  expect(botStatusWorkers(workers, (worker) => worker, 'runtime:env-b', scope)).toEqual([
    workers[2],
    workers[3]
  ])
})

it('lists every need but counts only the reader’s own', () => {
  const worker = (dispatchId: string, dot: BotWorkerRow['dot']): BotWorkerRow => ({
    kind: 'worker',
    key: `worker:${dispatchId}`,
    dispatchId,
    title: dispatchId,
    dot,
    origin: { kind: 'chat' },
    paneKey: null,
    workspaceId: null,
    at: 0,
    worker: null
  })
  const now = botNowForReader(
    {
      activity: {
        workers: [
          worker('mine', 'permission'),
          worker('hers', 'permission'),
          worker('hers-2', 'working')
        ],
        inProgress: [],
        automations: []
      },
      chatState: null,
      waitingChats: [
        { sessionId: 'my-chat', title: 'Mine' },
        { sessionId: 'her-chat', title: 'Hers' }
      ]
    },
    botOthersWorkScope(others({ dispatchIds: ['hers', 'hers-2'], chatIds: ['her-chat'] })),
    'local'
  )
  expect(now.needs).toHaveLength(4)
  expect(now.ownNeeds.map((need) => need.key)).toEqual(['side-chat:my-chat', 'worker:mine'])
  expect(now.needsYou).toBe(2)
  expect(now.working).toBe(0)
})

it('ranks the Home from the reader’s own rows, keeping their finished or failed mark', () => {
  const scope = botOthersWorkScope(others({ paneKeys: ['hers'] }))
  const row = (paneKey: string, state: 'working' | 'done', interrupted?: boolean) => ({
    paneKey,
    state,
    ...(interrupted ? { interrupted } : {})
  })
  // Hers is working; the reader's own finished: the dot says theirs finished, not idle or working.
  expect(
    readersWorktreeStatus([row('mine', 'done'), row('hers', 'working')], scope, 'active')
  ).toBe('done')
  // Their own terminal title still says working.
  expect(readersWorktreeStatus([row('hers', 'working')], scope, 'working')).toBe('working')
  // With none of hers there, the workspace's own status stands.
  expect(readersWorktreeStatus([row('mine', 'done')], scope, 'active')).toBeNull()
})

it('keeps live working status over a recent failed chat in the same bot home', () => {
  const scope = botOthersWorkScope(others({ paneKeys: ['hers'] }))
  const failedChat = {
    paneKey: 'mine-failed',
    state: 'done' as const,
    mainAgent: { state: 'done' as const, outcome: 'failure' as const }
  }
  const workingChat = { paneKey: 'mine-working', state: 'working' as const }
  const hers = { paneKey: 'hers', state: 'done' as const }

  expect(readersWorktreeStatus([failedChat, workingChat, hers], scope, 'active')).toBe('working')
  expect(readersWorktreeStatus([failedChat, hers], scope, 'active')).toBe('active')
})
