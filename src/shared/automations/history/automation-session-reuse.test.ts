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

type PaneStatus = ReturnType<Parameters<typeof findReusableAutomationRun>[0]['agentStatusForPane']>

function reuse(
  savedWorkspaceId: string,
  worktreeId: string,
  status: PaneStatus = { state: 'done', agentType: 'claude' }
): string | null {
  return findReusableAutomationRun({
    automationId: 'automation',
    agentId: 'claude',
    worktreeId,
    target: { hostId: 'local', repoId: 'repo', path: 'C:/app' },
    currentRunId: 'current',
    runs: [run(savedWorkspaceId)],
    agentStatusForPane: () => status,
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

describe('automation terminal reuse of a pane its last run left watching', () => {
  const lead = { stateStartedAt: 1 }
  it('reuses a pane whose finished turn left only background shells running', () => {
    expect(
      reuse('repo::C:/app', 'repo::C:/app', {
        state: 'working',
        workingMode: 'monitoring',
        agentType: 'claude',
        mainAgent: { ...lead, state: 'done' }
      })
    ).toBe('session')
  })

  it('never reuses a pane whose agent is working or about to wake', () => {
    expect(
      reuse('repo::C:/app', 'repo::C:/app', {
        state: 'working',
        workingMode: 'monitoring',
        agentType: 'claude',
        mainAgent: { ...lead, state: 'working' }
      })
    ).toBeNull()
    expect(
      reuse('repo::C:/app', 'repo::C:/app', {
        state: 'working',
        agentType: 'claude',
        mainAgent: { ...lead, state: 'done' }
      })
    ).toBeNull()
    expect(
      reuse('repo::C:/app', 'repo::C:/app', {
        state: 'working',
        workingMode: 'monitoring',
        agentType: 'claude',
        mainAgent: { ...lead, state: 'done' },
        claudeTaskWakeupPending: 'notification'
      })
    ).toBeNull()
  })
})
