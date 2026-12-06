import { describe, expect, it } from 'vitest'
import type { FleetDurableWorker } from './orchestration-fleet-projection'
import type { FleetAgentStatusEvidence } from './orchestration-fleet-agent-status-evidence'
import {
  projectOrchestrationFleetWorker,
  sessionActivityEvidence
} from './orchestration-fleet-worker-projection'

const NOW = Date.parse('2026-12-05T18:00:00.000Z')

const durable: FleetDurableWorker = {
  dispatchId: 'ctx_asleep_1',
  runId: 'run_asleep_1',
  taskId: 'task_asleep_1',
  parentTaskId: null,
  workerState: 'ready',
  workerStage: 'input_accepted',
  dispatchStatus: 'dispatched',
  outcome: 'in_progress',
  worktreeId: 'wt_asleep_1',
  agentTerminalHandle: 'structworker_asleep_1',
  paneKey: null,
  terminalState: null,
  resource: null,
  handedOn: null
}

function row(
  state: FleetAgentStatusEvidence['activity']['state'],
  extra: Partial<FleetAgentStatusEvidence['activity']> = {}
): FleetAgentStatusEvidence {
  const at = NOW - 90 * 60_000
  return {
    binding: { kind: 'unresolved', reason: 'pane_not_bound' },
    clock: { kind: 'observed', at },
    deliveredAt: at,
    activity: {
      paneKey: 'chat:session-asleep',
      connectionId: null,
      state,
      agentType: 'codex',
      model: 'gpt-6.1',
      worktreeId: 'wt_asleep_1',
      restoredUnconfirmed: false,
      providerSessionOnly: false,
      ...extra
    }
  }
}

describe('a worker asleep for inactivity in the fleet projection', () => {
  it('is live, owes no action and is not interrupted, keeping a waiting row as it was', () => {
    const worker = projectOrchestrationFleetWorker(durable, undefined, NOW, {
      status: 'asleep',
      activity: row('waiting')
    })
    expect(worker.liveness).toEqual({
      verdict: 'live',
      observedAt: NOW,
      source: 'execution_host',
      agentAsleep: true
    })
    expect(worker.stage).toEqual({
      worker: 'ready',
      dispatch: 'dispatched',
      detail: 'input_accepted',
      activity: 'waiting'
    })
    expect(worker.evidence).toEqual({
      durable: true,
      liveStatus: 'unavailable',
      lastObservedAt: NOW - 90 * 60_000
    })
    expect(worker.nextAction).toEqual({ kind: 'none', argv: [] })
    expect(worker.attention.categories).not.toContain('interruption')
  })

  it('reads a stale working row with waits as unknown, with no model or background wait', () => {
    const worker = projectOrchestrationFleetWorker(
      durable,
      undefined,
      NOW,
      {
        status: 'asleep',
        activity: row('working', {
          backgroundWait: { since: NOW - 95 * 60_000, commands: ['npm test'] }
        })
      },
      () => ({ since: NOW - 100 * 60_000 })
    )
    expect(worker.stage).toEqual({
      worker: 'ready',
      dispatch: 'dispatched',
      detail: 'input_accepted',
      activity: 'unknown'
    })
    expect(worker.provider).toEqual({ id: 'codex', model: 'gpt-6.1' })
  })

  it('takes its activity from the session row, excluding an unconfirmed restore as live does', () => {
    expect(sessionActivityEvidence({ status: 'asleep', activity: row('done') })).toEqual(
      row('done')
    )
    expect(
      sessionActivityEvidence({
        status: 'asleep',
        activity: row('done', { restoredUnconfirmed: true })
      })
    ).toBeUndefined()
  })

  it('still reads an exited session as recover, as before', () => {
    const worker = projectOrchestrationFleetWorker(durable, undefined, NOW, { status: 'exited' })
    expect(worker.liveness.verdict).toBe('exited')
    expect(worker.nextAction.kind).toBe('recover')
  })
})
