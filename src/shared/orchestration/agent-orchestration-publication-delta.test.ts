import { describe, expect, it } from 'vitest'
import type { AgentStatusOrchestrationContext } from '../agent-status/contracts/agent-status-types'
import {
  applyAgentOrchestrationDelta,
  encodeAgentOrchestrationDelta,
  orchestrationContextsEqual,
  reconcileOrchestrationContextMap,
  WindowAgentOrchestrationDeltaEncoder
} from './agent-orchestration-publication-delta'

type Contexts = Record<string, AgentStatusOrchestrationContext>

function makeContext(
  i: number,
  overrides: Partial<AgentStatusOrchestrationContext> = {}
): AgentStatusOrchestrationContext {
  return {
    taskId: `task-${i}`,
    dispatchId: `dispatch-${i}`,
    dispatchStatus: 'dispatched',
    parentPaneKey: 'coord:leaf',
    ...overrides
  }
}

describe('agent-orchestration-publication-delta', () => {
  it('reconciles unchanged maps by reference and preserves unchanged entries', () => {
    const attention: NonNullable<AgentStatusOrchestrationContext['attention']> = {
      categories: ['input'],
      requiresAction: true,
      pendingInputSequence: 1
    }
    const first: Contexts = {
      'p-1:leaf': makeContext(1, { attention }),
      'p-2:leaf': makeContext(2)
    }
    const clone: Contexts = {
      'p-1:leaf': makeContext(1, { attention: { ...attention, categories: ['input'] } }),
      'p-2:leaf': makeContext(2)
    }
    const unchanged = reconcileOrchestrationContextMap(first, clone)
    expect(unchanged.changed).toBe(false)
    expect(unchanged.contexts).toBe(first)

    const updated = reconcileOrchestrationContextMap(first, {
      'p-1:leaf': makeContext(1, { attention: { ...attention, pendingInputSequence: 2 } }),
      'p-2:leaf': makeContext(2)
    })
    expect(updated.changed).toBe(true)
    expect(updated.contexts['p-2:leaf']).toBe(first['p-2:leaf'])
    expect(updated.contexts['p-1:leaf']).not.toBe(first['p-1:leaf'])
    expect(orchestrationContextsEqual(first['p-1:leaf'], updated.contexts['p-1:leaf'])).toBe(false)
  })

  it('round-trips a small delta while preserving references for unchanged entries', () => {
    const base: Contexts = {}
    for (let i = 0; i < 100; i += 1) {
      base[`worker-${i}:leaf`] = makeContext(i)
    }
    const updated = makeContext(42, { dispatchStatus: 'completed' })
    const added = makeContext(100)
    const next: Contexts = { ...base, 'worker-42:leaf': updated, 'worker-100:leaf': added }
    delete next['worker-7:leaf']

    const delta = encodeAgentOrchestrationDelta(1, base, 2, next)
    expect(delta).toEqual({
      baseRevision: 1,
      revision: 2,
      set: { 'worker-42:leaf': updated, 'worker-100:leaf': added },
      delete: ['worker-7:leaf']
    })

    const applied = applyAgentOrchestrationDelta(base, 1, delta!)
    expect(applied).not.toBeNull()
    expect(applied!.contexts).toEqual(next)
    expect(applied!.contexts['worker-0:leaf']).toBe(base['worker-0:leaf'])
    expect(applied!.contexts['worker-42:leaf']).toBe(updated)
    expect(applied!.contexts['worker-100:leaf']).toBe(added)
    expect(applied!.changedKeys).toEqual(
      new Set(['worker-7:leaf', 'worker-42:leaf', 'worker-100:leaf'])
    )
    expect(applyAgentOrchestrationDelta(base, 99, delta!)).toBeNull()
  })

  it('falls back to a full map when churn is at least half or the map empties', () => {
    const base: Contexts = {
      'w-0:leaf': makeContext(0),
      'w-1:leaf': makeContext(1),
      'w-2:leaf': makeContext(2),
      'w-3:leaf': makeContext(3)
    }
    const halfChanged: Contexts = {
      ...base,
      'w-0:leaf': makeContext(0, { dispatchStatus: 'completed' }),
      'w-1:leaf': makeContext(1, { dispatchStatus: 'completed' })
    }
    expect(encodeAgentOrchestrationDelta(1, base, 2, halfChanged)).toBeNull()
    expect(encodeAgentOrchestrationDelta(1, base, 2, {})).toBeNull()
  })

  it('self-heals per-window encoding across base mismatches, reloads, and clears', () => {
    const encoder = new WindowAgentOrchestrationDeltaEncoder()
    const base: Contexts = {}
    for (let i = 0; i < 20; i += 1) {
      base[`w-${i}:leaf`] = makeContext(i)
    }
    const rev2 = { ...base, 'w-5:leaf': makeContext(5, { dispatchStatus: 'completed' }) }
    const rev3 = { ...rev2, 'w-6:leaf': makeContext(6, { dispatchStatus: 'completed' }) }

    let tracked = 0
    const onTrack = () => {
      tracked += 1
    }
    const first = encoder.encodeReply(
      1,
      'gen-1',
      undefined,
      { agentOrchestrationRevision: 1, agentOrchestrationByPaneKey: base },
      onTrack
    )
    expect(first.agentOrchestrationByPaneKey).toBe(base)
    expect(first.agentOrchestrationDelta).toBeUndefined()
    expect(tracked).toBe(1)

    const deltaReply = encoder.encodeReply(
      1,
      'gen-1',
      1,
      { agentOrchestrationRevision: 2, agentOrchestrationByPaneKey: rev2 },
      onTrack
    )
    expect(deltaReply.agentOrchestrationByPaneKey).toBeUndefined()
    expect(deltaReply.agentOrchestrationDelta).toEqual({
      baseRevision: 1,
      revision: 2,
      set: { 'w-5:leaf': rev2['w-5:leaf'] }
    })
    expect(tracked).toBe(1)

    // Renderer reload falls back to a full map.
    const reloadReply = encoder.encodeReply(1, 'gen-2', 2, {
      agentOrchestrationRevision: 3,
      agentOrchestrationByPaneKey: rev3
    })
    expect(reloadReply.agentOrchestrationByPaneKey).toBe(rev3)
    expect(reloadReply.agentOrchestrationDelta).toBeUndefined()

    // Cleared reply drops the window baseline so the next publish sends full state.
    encoder.encodeReply(1, 'gen-2', 3, { agentOrchestrationRevision: 4 })
    const afterClear = encoder.encodeReply(1, 'gen-2', 4, {
      agentOrchestrationRevision: 5,
      agentOrchestrationByPaneKey: rev3
    })
    expect(afterClear.agentOrchestrationByPaneKey).toBe(rev3)
    expect(afterClear.agentOrchestrationDelta).toBeUndefined()
  })
})
