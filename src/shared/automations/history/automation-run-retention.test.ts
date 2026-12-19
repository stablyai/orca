import { expect, it } from 'vitest'
import type { AutomationRun } from './automation-run'
import { pruneAutomationRuns } from './automation-run-retention'

function completed(id: string, createdAt: number, automationId = 'a'): AutomationRun {
  return {
    id,
    automationId,
    title: id,
    scheduledFor: createdAt,
    status: 'completed',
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
}

it('keeps all legacy rows when their ID wins a tied cutoff', () => {
  const old = completed('shared', 1)
  const latest = completed('shared', 2)
  const tied = completed('other', 2)
  expect(pruneAutomationRuns([old, latest, tied], 1)).toEqual([old, latest])
})

it('honors IDs retained by an automation within its budget', () => {
  const old = completed('shared', 1)
  const other = completed('shared', 2, 'b')
  const latest = completed('new', 3)
  const runs = [old, other, latest]
  expect(pruneAutomationRuns(runs, 1)).toEqual(runs)
  expect(pruneAutomationRuns(runs, 0)).toEqual([])
})
