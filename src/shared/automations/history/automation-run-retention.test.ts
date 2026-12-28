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

  it('keeps a finished run whose chat still waits on its close timer', () => {
    const chat = {
      ...makeRuns('completed', 1, 0)[0],
      id: 'open-chat',
      sessionKind: 'chat' as const,
      chatSessionId: 'chat-1',
      session: { phase: 'idle' as const, since: 0 }
    }
    const later = makeRuns('completed', 100, 10)

    expect(pruneAutomationRuns([chat, ...later])).toEqual([chat, ...later.slice(1)])
  })
})
