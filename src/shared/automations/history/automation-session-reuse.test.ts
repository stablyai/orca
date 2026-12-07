import { describe, expect, it } from 'vitest'
import type { AutomationRun } from './automation-run'
import { findReusableAutomationRun } from './automation-session-reuse'

function run(workspaceId: string): AutomationRun {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reuse reads only these fields.
  return {
    id: 'previous',
    automationId: 'automation',
    workspaceId,
    status: 'completed',
    terminalPaneKey: 'pane',
    terminalPtyId: 'pty',
    createdAt: 1,
    startedAt: null,
    dispatchedAt: null
  } as AutomationRun
}

function reuse(savedWorkspaceId: string, worktreeId: string): string | null {
  return findReusableAutomationRun({
    automationId: 'automation',
    agentId: 'claude',
    worktreeId,
    target: { hostId: 'local', repoId: 'repo', path: 'C:/app' },
    currentRunId: 'current',
    runs: [run(savedWorkspaceId)],
    agentStatusForPane: () => ({ state: 'done', agentType: 'claude' }),
    liveSession: () => 'session'
  })
}

describe('automation terminal reuse across drive-separator spellings', () => {
  it('reuses a run saved under the other spelling of the same worktree', () => {
    expect(reuse('repo::C:\\app', 'repo::C:/app')).toBe('session')
    expect(reuse('repo::C:/app', 'repo::C:\\app')).toBe('session')
  })

  it('still never reuses another worktree', () => {
    expect(reuse('repo::C:\\other', 'repo::C:/app')).toBeNull()
  })
})
