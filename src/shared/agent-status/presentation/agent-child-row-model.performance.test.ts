import { expect, it } from 'vitest'
import type { AgentChildWorkView } from '../child-work/agent-status-child-work-view'
import { buildAgentChildRowModels } from './agent-child-row-model'

// Before #76116, Orca rebuilt the ownership index per row. Count parent reads through the public row builder.
it.each([
  [100, 200],
  [1000, 2000]
])('bounds ownership reads for %i children', (size, limit) => {
  let reads = 0
  const views = Array.from({ length: size }, (_, i): AgentChildWorkView => ({
    id: String(i),
    kind: 'agent',
    state: 'working',
    membership: 'live',
    get parentChildWorkId() {
      reads++
      return i === 0 ? undefined : '0'
    },
    firstObservedAt: 1,
    observedAt: 1,
    stoppable: false,
    invocation: { invocationId: String(i), generation: 1 }
  }))
  const rows = buildAgentChildRowModels(views, {
    parentEvidenceFresh: true,
    transportObservation: 'live',
    parentObservedAt: 1,
    hostClockOffsetMs: 0
  })
  expect(rows[0].owned).toHaveLength(size - 1)
  expect(reads).toBeLessThanOrEqual(limit)
})
