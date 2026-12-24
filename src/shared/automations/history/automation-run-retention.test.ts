import { describe, expect, it } from 'vitest'
import type { AutomationRun, AutomationRunStatus } from './automation-run'
import { pruneAutomationRuns } from './automation-run-retention'

function makeRuns(status: AutomationRunStatus, count: number, firstCreatedAt: number) {
  return Array.from({ length: count }, (_, i): AutomationRun => {
    const createdAt = firstCreatedAt + i
    return {
      id: `${status}-${i}`,
      automationId: 'auto-1',
      title: 'Check',
      scheduledFor: createdAt,
      status,
      trigger: 'scheduled',
      workspaceId: null,
      sessionKind: 'terminal',
      chatSessionId: null,
      terminalSessionId: null,
      terminalPaneKey: null,
      terminalPtyId: null,
      outputSnapshot: null,
      precheckResult: null,
      usage: null,
      error: null,
      startedAt: null,
      dispatchedAt: null,
      createdAt
    }
  })
}

describe('pruneAutomationRuns', () => {
  it('does not let skipped_precheck rows evict real runs', () => {
    const real = makeRuns('completed', 40, 0)
    const skipped = makeRuns('skipped_precheck', 500, 1000)

    expect(pruneAutomationRuns([...real, ...skipped])).toEqual([...real, ...skipped.slice(-10)])
  })

  it('keeps skipped_precheck rows inside the total limit', () => {
    const real = makeRuns('completed', 100, 0)
    const skipped = makeRuns('skipped_precheck', 50, 1000)

    expect(pruneAutomationRuns([...real, ...skipped])).toEqual([
      ...real.slice(-90),
      ...skipped.slice(-10)
    ])
  })
})
