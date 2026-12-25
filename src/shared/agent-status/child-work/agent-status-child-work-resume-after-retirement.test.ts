import { expect, it } from 'vitest'
import { createAgentStatusStore } from '../store/agent-status-store'
import { createAgentChildWorkAdmission } from './agent-status-child-work-admission'
import type { AgentChildWorkEvidence } from './agent-status-child-work-evidence'
import { reconcileAgentChildWorkEvidence } from './agent-status-child-work-reconciliation'
import { makeStructuredAgentStatusSubject } from '../contracts/agent-status-subject'

it('records every later run of an agent whose first record a new turn retired', () => {
  const parent = makeStructuredAgentStatusSubject(
    { executionHostId: 'local', wslDistro: null, workspaceId: '/folder', workspaceKind: 'folder' },
    'session-1'
  )
  const store = createAgentStatusStore({ epoch: 'resume-after-retirement', mode: 'authority' })
  store.applyMutation({ parent: { subject: parent } })
  let identity = 0
  const admission = createAgentChildWorkAdmission(store, {
    mintChildWorkId: () => `child-${++identity}`
  })
  let clock = 100
  const reconcile = (edge: AgentChildWorkEvidence) =>
    reconcileAgentChildWorkEvidence({
      store,
      admission,
      parent,
      provider: 'claude',
      evidence: [edge]
    })
  const handle = (runId: string) => ({ idKind: 'task_id' as const, id: 'agent-1', runId })
  const runs = (runId: string) =>
    reconcile({
      type: 'live',
      observedAt: ++clock,
      child: {
        handle: handle(runId),
        kind: 'agent',
        residency: 'background',
        state: 'working',
        stoppable: true
      }
    })
  const ends = (runId: string) =>
    reconcile({
      type: 'ended',
      observedAt: ++clock,
      handle: handle(runId),
      outcome: 'succeeded'
    })

  runs('toolu_1')
  ends('toolu_1')
  reconcile({ type: 'turn-started', observedAt: ++clock })
  expect(store.getChildren(parent)).toEqual([])

  runs('toolu_2')
  ends('toolu_2')
  expect(runs('toolu_3').rejected).toEqual([])
  const third = [{ membership: 'live', state: 'working', invocation: { invocationId: 'toolu_3' } }]
  expect(store.getChildren(parent)).toMatchObject(third)

  // Late frames of the retired run neither replace the live one nor end it.
  runs('toolu_1')
  ends('toolu_1')
  expect(store.getChildren(parent)).toMatchObject(third)

  ends('toolu_3')
  expect(store.getChildren(parent)).toMatchObject([{ membership: 'settled', outcome: 'succeeded' }])
})
