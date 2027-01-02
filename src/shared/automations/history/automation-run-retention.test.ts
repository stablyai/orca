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

  it('keeps newer real runs ahead of older skipped_precheck rows when remaining slots are tight', () => {
    const protectedRuns = makeRuns('completed', 95, 0).map((run, i) => ({
      ...run,
      id: `protected-${i}`,
      terminalPtyId: `pty-${i}`
    }))
    const oldSkipped = makeRuns('skipped_precheck', 10, 100)
    const newerReal = makeRuns('completed', 5, 2000)

    expect(pruneAutomationRuns([...protectedRuns, ...oldSkipped, ...newerReal])).toEqual([
      ...protectedRuns,
      ...newerReal
    ])
  })

  it('protects unrecovered pre-start failures from being evicted by manual refusals', () => {
    const failedStarts = makeRuns('dispatch_failed', 5, 100).map((run) => ({
      ...run,
      notStarted: true as const,
      retryableStartFailure: true as const
    }))
    const manualRefusals = makeRuns('skipped_unavailable', 96, 1000).map((run) => ({
      ...run,
      trigger: 'manual' as const
    }))

    const pruned = pruneAutomationRuns([...failedStarts, ...manualRefusals])
    expect(pruned).toHaveLength(100)
    expect(pruned.slice(0, 5)).toEqual(failedStarts)
  })

  it('protects flagless undelivered dispatch_failed runs from being evicted by manual refusals', () => {
    const [flaglessFailure] = makeRuns('dispatch_failed', 1, 100)
    const manualRefusals = makeRuns('skipped_unavailable', 100, 1000).map((run) => ({
      ...run,
      trigger: 'manual' as const
    }))

    const pruned = pruneAutomationRuns([flaglessFailure!, ...manualRefusals])
    expect(pruned).toHaveLength(100)
    expect(pruned[0]).toEqual(flaglessFailure)
  })

  it('keeps exhausted non-manual start failures protected after a delivered manual recovery run', () => {
    const failedStarts = makeRuns('dispatch_failed', 5, 100).map((run) => ({
      ...run,
      notStarted: true as const,
      retryableStartFailure: true as const
    }))
    const manualRefusals = makeRuns('skipped_unavailable', 95, 1000).map((run) => ({
      ...run,
      trigger: 'manual' as const
    }))
    const [manualDelivered] = makeRuns('dispatch_failed', 1, 2000).map((run) => ({
      ...run,
      id: 'manual-delivered',
      trigger: 'manual' as const,
      launchedAt: 2001,
      chatSessionId: 'chat-recovery'
    }))
    const [extraManualRefusal] = makeRuns('skipped_unavailable', 1, 3000).map((run) => ({
      ...run,
      id: 'extra-manual-refusal',
      trigger: 'manual' as const
    }))

    const pruned = pruneAutomationRuns([
      ...failedStarts,
      ...manualRefusals,
      manualDelivered!,
      extraManualRefusal!
    ])
    expect(pruned).toHaveLength(100)
    expect(pruned.slice(0, 5)).toEqual(failedStarts)
  })

  it('protects the newest delivered manual recovery run from eviction by later manual refusals', () => {
    const failedStarts = makeRuns('dispatch_failed', 5, 100).map((run) => ({
      ...run,
      notStarted: true as const,
      retryableStartFailure: true as const
    }))
    const [manualDelivered] = makeRuns('completed', 1, 200).map((run) => ({
      ...run,
      id: 'manual-delivered',
      trigger: 'manual' as const,
      chatSessionId: 'chat-recovery'
    }))
    const manualRefusals = makeRuns('skipped_unavailable', 95, 1000).map((run) => ({
      ...run,
      trigger: 'manual' as const
    }))

    const pruned = pruneAutomationRuns([...failedStarts, manualDelivered!, ...manualRefusals])
    expect(pruned).toHaveLength(100)
    expect(pruned.slice(0, 6)).toEqual([...failedStarts, manualDelivered])
  })
})
