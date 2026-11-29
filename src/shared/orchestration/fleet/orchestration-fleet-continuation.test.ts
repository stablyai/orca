import { describe, expect, it } from 'vitest'
import type { FleetDurableWorker, FleetSessionObservation } from './orchestration-fleet-projection'
import { projectOrchestrationFleetWorker } from './orchestration-fleet-worker-projection'

const NOW = Date.parse('2026-11-29T00:00:00Z')

function settledRetainedChat(overrides: Partial<FleetDurableWorker> = {}): FleetDurableWorker {
  return {
    dispatchId: 'ctx_neon',
    taskId: 'task_neon',
    runId: 'run_a',
    parentTaskId: 'task_root',
    workerState: 'succeeded',
    dispatchStatus: 'completed',
    workerStage: 'process_exited',
    agentTerminalHandle: 'structworker_abc',
    paneKey: null,
    worktreeId: 'wt_1',
    terminalState: 'retained',
    terminationReason: 'exited',
    resource: {
      id: 'wtr_1',
      ownerDispatchId: 'ctx_neon',
      worktreeId: 'wt_1',
      paneKey: null,
      hostScope: null,
      ownershipState: 'owned',
      releaseState: 'retained',
      updatedAt: '2026-11-29T00:00:00Z'
    },
    ...overrides
  }
}

const resumable: FleetSessionObservation = {
  status: 'exited',
  native: { provider: 'antigravity', providerStopped: 'idle', accountChangedAtLastLaunch: false }
}

describe('a settled worker whose retained chat ended but stays resumable', () => {
  it('reports the resumable conversation and how to continue it, and still owes nothing', () => {
    const worker = projectOrchestrationFleetWorker(settledRetainedChat(), undefined, NOW, resumable)
    expect(worker.liveness.verdict).toBe('exited')
    expect(worker.nextAction).toEqual({ kind: 'none', argv: [] })
    expect(worker.provider).toEqual({ id: 'antigravity', model: null })
    expect(worker.continuation).toEqual({
      native: 'resumable',
      providerStopped: 'idle',
      accountChangedAtLastLaunch: false,
      argv: [
        'orchestration',
        'send',
        '--to',
        'dispatch:ctx_neon',
        '--subject',
        '...',
        '--body',
        '...'
      ]
    })
  })

  it('carries an account change at the last launch', () => {
    const worker = projectOrchestrationFleetWorker(settledRetainedChat(), undefined, NOW, {
      status: 'exited',
      native: {
        provider: 'codex',
        providerStopped: 'account-switch',
        accountChangedAtLastLaunch: true
      }
    })
    expect(worker.continuation).toMatchObject({
      providerStopped: 'account-switch',
      accountChangedAtLastLaunch: true
    })
  })

  it('claims nothing without the host proving a resumable conversation', () => {
    for (const session of [
      { status: 'exited' } as const,
      { status: 'unverifiable', detail: 'host gone' } as const,
      undefined
    ]) {
      const worker = projectOrchestrationFleetWorker(settledRetainedChat(), undefined, NOW, session)
      expect(worker.continuation).toBeUndefined()
      expect(worker.provider).toBeNull()
      expect(worker.nextAction.kind).toBe('none')
    }
  })

  it('claims nothing for a chat that was released, handed on, not retained, or not settled', () => {
    const cases: Partial<FleetDurableWorker>[] = [
      { workerStage: 'released' },
      { handedOn: { toDispatchId: 'ctx_next', resource: null } },
      { resource: { ...settledRetainedChat().resource!, releaseState: 'active' } },
      { resource: { ...settledRetainedChat().resource!, ownershipState: 'transferred' } },
      { workerState: 'ready', dispatchStatus: 'dispatched' }
    ]
    for (const overrides of cases) {
      const worker = projectOrchestrationFleetWorker(
        settledRetainedChat(overrides),
        undefined,
        NOW,
        resumable
      )
      expect(worker.continuation).toBeUndefined()
    }
  })
})
