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
  native: {
    provider: 'antigravity',
    endReason: 'idle',
    accountAtLastLaunch: 'same',
    followUp: 'available'
  }
}

describe('a settled worker whose retained chat ended but stays resumable', () => {
  it('reports saved history and how to give it more work, and still owes nothing', () => {
    const worker = projectOrchestrationFleetWorker(settledRetainedChat(), undefined, NOW, resumable)
    expect(worker.liveness.verdict).toBe('exited')
    expect(worker.nextAction).toEqual({ kind: 'none', argv: [] })
    expect(worker.provider).toEqual({ id: 'antigravity', model: null })
    expect(worker.continuation).toEqual({
      history: 'saved',
      endReason: 'idle',
      accountAtLastLaunch: 'same',
      followUp: 'available',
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

  it('keeps saved history apart from follow-up eligibility, and an unknown account unknown', () => {
    for (const followUp of ['refused', 'unknown'] as const) {
      const worker = projectOrchestrationFleetWorker(settledRetainedChat(), undefined, NOW, {
        status: 'exited',
        native: {
          provider: 'codex',
          endReason: 'account-switch',
          accountAtLastLaunch: 'unknown',
          followUp
        }
      })
      // No command without a plan that says mail starts a follow-up.
      expect(worker.continuation).toEqual({
        history: 'saved',
        endReason: 'account-switch',
        accountAtLastLaunch: 'unknown',
        followUp
      })
      expect(worker.nextAction.kind).toBe('none')
    }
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
