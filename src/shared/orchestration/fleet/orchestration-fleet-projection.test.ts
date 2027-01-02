import { describe, expect, it } from 'vitest'
import type { FleetAgentStatusEvidence } from './orchestration-fleet-agent-status-evidence'
import {
  projectAllOrchestrationFleetWorkers,
  projectOrchestrationFleet,
  type FleetDurableWorker
} from './orchestration-fleet-projection'

function makeWorker(
  dispatchId: string,
  paneKey: string,
  terminalHandle: string
): FleetDurableWorker {
  return {
    dispatchId,
    taskId: `task-${dispatchId}`,
    runId: 'run-1',
    parentTaskId: null,
    workerState: 'ready',
    dispatchStatus: 'dispatched',
    workerStage: 'running',
    agentTerminalHandle: terminalHandle,
    paneKey,
    worktreeId: 'wt-1',
    terminalState: 'active',
    resource: {
      id: `res-${dispatchId}`,
      ownerDispatchId: dispatchId,
      worktreeId: 'wt-1',
      paneKey,
      processIncarnation: 'inc-1',
      hostScope: null,
      ownershipState: 'owned',
      releaseState: 'active',
      updatedAt: '2026-12-07T00:00:00.000Z'
    }
  }
}

describe('projectOrchestrationFleet pagination ownership fencing', () => {
  it('does not bind pane-scoped status evidence when two workers share a pane across a page boundary', () => {
    const now = 1_700_000_000_000
    const workers = [
      makeWorker('d1', 'pane-shared', 'term-shared'),
      makeWorker('d2', 'pane-shared', 'term-shared')
    ]
    const statuses: FleetAgentStatusEvidence[] = [
      {
        binding: {
          kind: 'pane',
          paneKey: 'pane-shared',
          terminalHandle: 'term-shared',
          processIncarnation: 'inc-1'
        },
        clock: { kind: 'observed', at: now - 1_000 },
        deliveredAt: now - 1_000,
        activity: {
          paneKey: 'pane-shared',
          connectionId: null,
          state: 'working',
          agentType: 'claude',
          model: 'claude-sonnet-4',
          worktreeId: 'wt-1',
          restoredUnconfirmed: false,
          providerSessionOnly: false
        }
      }
    ]

    const page1 = projectOrchestrationFleet({ workers, statuses, limit: 1, now })
    const page2 = projectOrchestrationFleet({
      workers,
      statuses,
      limit: 1,
      cursor: page1.page.nextCursor ?? undefined,
      now
    })

    expect(page1.workers[0]?.liveness).toEqual({ verdict: 'unverifiable', reason: 'missing_status' })
    expect(page2.workers[0]?.liveness).toEqual({ verdict: 'unverifiable', reason: 'missing_status' })
  })

  it('still binds pane-scoped status evidence when a worker uniquely owns the pane across the fleet', () => {
    const now = 1_700_000_000_000
    const workers = [
      makeWorker('d1', 'pane-1', 'term-1'),
      makeWorker('d2', 'pane-2', 'term-2')
    ]
    const statuses: FleetAgentStatusEvidence[] = [
      {
        binding: {
          kind: 'pane',
          paneKey: 'pane-1',
          terminalHandle: 'term-1',
          processIncarnation: 'inc-1'
        },
        clock: { kind: 'observed', at: now - 1_000 },
        deliveredAt: now - 1_000,
        activity: {
          paneKey: 'pane-1',
          connectionId: null,
          state: 'working',
          agentType: 'claude',
          model: 'claude-sonnet-4',
          worktreeId: 'wt-1',
          restoredUnconfirmed: false,
          providerSessionOnly: false
        }
      }
    ]

    const page1 = projectOrchestrationFleet({ workers, statuses, limit: 1, now })
    expect(page1.workers[0]?.liveness).toEqual({
      verdict: 'live',
      observedAt: now - 1_000,
      source: 'agent_status'
    })
  })

  it('projects the complete fleet with one fleet-wide ownership index', () => {
    const now = 1_700_000_000_000
    const workers = [
      makeWorker('d1', 'pane-shared', 'term-shared'),
      makeWorker('d2', 'pane-unique', 'term-unique'),
      makeWorker('d3', 'pane-shared', 'term-shared')
    ]
    const statuses: FleetAgentStatusEvidence[] = [
      {
        binding: {
          kind: 'pane',
          paneKey: 'pane-shared',
          terminalHandle: 'term-shared',
          processIncarnation: 'inc-1'
        },
        clock: { kind: 'observed', at: now - 1_000 },
        deliveredAt: now - 1_000,
        activity: {
          paneKey: 'pane-shared',
          connectionId: null,
          state: 'working',
          agentType: 'claude',
          model: 'claude-sonnet-4',
          worktreeId: 'wt-1',
          restoredUnconfirmed: false,
          providerSessionOnly: false
        }
      },
      {
        binding: {
          kind: 'pane',
          paneKey: 'pane-unique',
          terminalHandle: 'term-unique',
          processIncarnation: 'inc-1'
        },
        clock: { kind: 'observed', at: now - 1_000 },
        deliveredAt: now - 1_000,
        activity: {
          paneKey: 'pane-unique',
          connectionId: null,
          state: 'working',
          agentType: 'claude',
          model: 'claude-sonnet-4',
          worktreeId: 'wt-1',
          restoredUnconfirmed: false,
          providerSessionOnly: false
        }
      }
    ]

    const projected = projectAllOrchestrationFleetWorkers({ workers, statuses, now })
    expect(projected[0]?.liveness).toEqual({ verdict: 'unverifiable', reason: 'missing_status' })
    expect(projected[1]?.liveness).toEqual({
      verdict: 'live',
      observedAt: now - 1_000,
      source: 'agent_status'
    })
    expect(projected[2]?.liveness).toEqual({ verdict: 'unverifiable', reason: 'missing_status' })
  })
})
