import { expect, it } from 'vitest'
import { createAgentStatusStore } from '../store/agent-status-store'
import { makeStructuredAgentStatusSubject } from '../contracts/agent-status-subject'
import { finishedChildWork } from './agent-child-work-listing'
import { createAgentChildWorkAdmission } from './agent-status-child-work-admission'
import type { AgentChildWorkEvidence } from './agent-status-child-work-evidence'
import { reconcileAgentChildWorkEvidence } from './agent-status-child-work-reconciliation'
import { projectAgentChildWorkViews } from './agent-status-child-work-view'

it('keeps finished agents until the next send, and the newest workflow runs until a new conversation', () => {
  const parent = makeStructuredAgentStatusSubject(
    { executionHostId: 'local', wslDistro: null, workspaceId: '/folder', workspaceKind: 'folder' },
    'session-1'
  )
  const store = createAgentStatusStore({ epoch: 'finished-retention', mode: 'authority' })
  store.applyMutation({ parent: { subject: parent } })
  let identity = 0
  const admission = createAgentChildWorkAdmission(store, {
    mintChildWorkId: () => `child-${++identity}`
  })
  let clock = 100
  const reconcile = (...evidence: AgentChildWorkEvidence[]) =>
    reconcileAgentChildWorkEvidence({ store, admission, parent, provider: 'claude', evidence })
  const starts = (id: string, kind: 'agent' | 'workflow') =>
    reconcile({
      type: 'live',
      observedAt: ++clock,
      child: {
        handle: { idKind: 'task_id', id, runId: `run-${id}` },
        kind,
        name: id,
        residency: 'background',
        state: 'working',
        stoppable: true,
        ...(kind === 'workflow' ? { workflow: { phases: [], agents: [] } } : {})
      }
    })
  const ends = (id: string, outcome: 'succeeded' | 'failed' | 'cancelled') =>
    reconcile({
      type: 'ended',
      observedAt: ++clock,
      handle: { idKind: 'task_id', id, runId: `run-${id}` },
      outcome
    })
  const stored = () => store.getChildren(parent).map((child) => child.name)
  const finished = () =>
    finishedChildWork(projectAgentChildWorkViews(store.getChildren(parent), [])).map(
      (view) => view.name
    )

  for (const [id, outcome] of [
    ['good', 'succeeded'],
    ['bad', 'failed'],
    ['stopped', 'cancelled']
  ] as const) {
    starts(id, 'agent')
    ends(id, outcome)
  }
  starts('live-run', 'workflow')
  const runs = Array.from({ length: 12 }, (_, index) => `wf-${index}`)
  for (const id of runs) {
    starts(id, 'workflow')
    ends(id, id === 'wf-11' ? 'failed' : 'succeeded')
  }
  expect(finished()).toEqual(['good', ...runs.slice(2)])

  reconcile({ type: 'turn-started', observedAt: ++clock })
  expect(finished()).toEqual(runs.slice(2))
  expect(new Set(stored())).toEqual(new Set(['live-run', ...runs.slice(2)]))

  reconcile({ type: 'turn-started', observedAt: ++clock, newConversation: true })
  expect(stored()).toEqual(['live-run'])
})
