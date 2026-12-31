import { describe, expect, it } from 'vitest'
import type { AutomationRun, AutomationRunStatus } from './automation-run'
import {
  ENDED_WAIT_RUN_RETENTION_MS,
  MAX_ENDED_WAIT_RUNS,
  pruneAutomationRuns
} from './automation-run-retention'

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

  it('bounds ended-wait runs by age and global cap without evicting living automations', () => {
    const now = 1_800_000_000_000
    const living = makeRuns('completed', 100, 1000)
    const expiredWait: AutomationRun = {
      ...makeRuns('completed', 1, 500)[0]!,
      id: 'ended-expired',
      automationId: 'wait-expired',
      endedWait: {
        name: 'Expired wait',
        botId: 'bot-1',
        endedAt: now - ENDED_WAIT_RUN_RETENTION_MS - 1
      }
    }
    const recentWaits = Array.from({ length: MAX_ENDED_WAIT_RUNS + 15 }, (_, i): AutomationRun => ({
      ...makeRuns('completed', 1, 10_000 + i)[0]!,
      id: `ended-${i}`,
      automationId: `wait-${i}`,
      endedWait: {
        name: `Wait ${i}`,
        botId: 'bot-1',
        endedAt: now - (MAX_ENDED_WAIT_RUNS + 15 - i) * 1000
      }
    }))

    const pruned = pruneAutomationRuns([expiredWait, ...living, ...recentWaits], 100, now)
    expect(pruned.filter((run) => !run.endedWait).map((run) => run.id)).toEqual(
      living.map((run) => run.id)
    )
    expect(pruned.filter((run) => run.endedWait).map((run) => run.id)).toEqual(
      recentWaits.slice(-MAX_ENDED_WAIT_RUNS).map((run) => run.id)
    )
  })
})
