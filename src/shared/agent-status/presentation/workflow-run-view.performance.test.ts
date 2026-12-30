import { expect, it } from 'vitest'
import { workflowRunView } from './workflow-run-view'

// STA-34820 (#80399): each phase used to rescan every agent on each progress update.
it('reads the roster once even when every agent has its own phase', () => {
  const phases = Array.from({ length: 100 }, (_, index) => ({
    index,
    title: String(index),
    total: 1,
    done: 0,
    failed: 0,
    queued: 0
  }))
  let reads = 0
  const agents = phases.map(({ index }) => ({
    index,
    label: String(index),
    state: 'running' as const,
    get phaseIndex() {
      reads++
      return index
    }
  }))
  const run = workflowRunView({
    id: 'run',
    kind: 'workflow',
    firstObservedAt: 1,
    observedAt: 2,
    stoppable: false,
    invocation: { invocationId: 'spawn', generation: 1 },
    membership: 'live',
    state: 'working',
    workflow: { phases, agents }
  })
  expect(run?.running).toBe(100)
  // One read for grouping and one to omit phaseIndex from each displayed agent.
  expect(reads).toBe(200)
})
