import { describe, expect, it } from 'vitest'
import type { AutomationRun } from './automation-run'
import {
  findReusableAutomationRun,
  type AutomationSessionReuseCandidate,
  type AutomationSessionReuseStatus
} from './automation-session-reuse'

function makeRun(overrides: Partial<AutomationRun> & { workspaceId?: string } = {}): AutomationRun {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reuse reads only these fields.
  return {
    id: 'previous',
    automationId: 'automation',
    workspaceId: 'repo::C:/app',
    status: 'completed',
    terminalPaneKey: 'pane',
    terminalPtyId: 'pty',
    createdAt: 1,
    startedAt: null,
    dispatchedAt: 100,
    ...overrides
  } as AutomationRun
}

function reuse(
  savedWorkspaceId: string,
  worktreeId: string,
  status: AutomationSessionReuseStatus | undefined = { state: 'done', agentType: 'claude' }
): AutomationSessionReuseCandidate<string> {
  return findReusableAutomationRun({
    automationId: 'automation',
    agentId: 'claude',
    worktreeId,
    target: { hostId: 'local', repoId: 'repo', path: 'C:/app' },
    currentRunId: 'current',
    runs: [makeRun({ workspaceId: savedWorkspaceId })],
    agentStatusForPane: () => status,
    liveSession: () => 'session'
  })
}

describe('automation terminal reuse across drive-separator spellings', () => {
  it('reuses a run saved under the other spelling of the same worktree', () => {
    expect(reuse('repo::C:\\app', 'repo::C:/app')).toEqual({ kind: 'reuse', session: 'session' })
    expect(reuse('repo::C:/app', 'repo::C:\\app')).toEqual({ kind: 'reuse', session: 'session' })
  })

  it('still never reuses another worktree', () => {
    expect(reuse('repo::C:\\other', 'repo::C:/app')).toEqual({ kind: 'none' })
  })
})

describe('automation terminal reuse candidate classification', () => {
  function classify(
    runs: readonly AutomationRun[],
    statusByPane: Record<string, AutomationSessionReuseStatus | undefined>,
    livePanes: ReadonlySet<string> = new Set(['pane', 'pane-new', 'pane-old'])
  ): AutomationSessionReuseCandidate<string> {
    return findReusableAutomationRun({
      automationId: 'automation',
      agentId: 'claude',
      worktreeId: 'repo::C:/app',
      target: { hostId: 'local', repoId: 'repo', path: 'C:/app' },
      currentRunId: 'current',
      runs,
      agentStatusForPane: (paneKey) => statusByPane[paneKey],
      liveSession: (run) => (livePanes.has(run.terminalPaneKey) ? run.terminalPaneKey : null)
    })
  }

  it('reuses done and monitoring panes whose main agent is done', () => {
    expect(
      classify([makeRun()], {
        pane: {
          state: 'working',
          workingMode: 'monitoring',
          agentType: 'claude',
          mainAgent: { state: 'done' }
        }
      })
    ).toEqual({ kind: 'reuse', session: 'pane' })
  })

  it.each<[string, AutomationSessionReuseStatus]>([
    ['working non-monitoring', { state: 'working', agentType: 'claude' }],
    ['waiting on approval', { state: 'waiting', agentType: 'claude' }],
    ['blocked', { state: 'blocked', agentType: 'claude' }],
    [
      'monitoring whose main agent is still working',
      {
        state: 'working',
        workingMode: 'monitoring',
        agentType: 'claude',
        mainAgent: { state: 'working' }
      }
    ],
    [
      'monitoring with a pending Claude task wakeup notification',
      {
        state: 'working',
        workingMode: 'monitoring',
        claudeTaskWakeupPending: 'notification',
        agentType: 'claude',
        mainAgent: { state: 'done' }
      }
    ]
  ])('classifies %s as busy', (_label, status) => {
    expect(classify([makeRun()], { pane: status })).toEqual({ kind: 'busy', session: 'pane' })
  })

  it('short-circuits on a live dispatched newest pane before any older idle pane', () => {
    const runs = [
      makeRun({
        id: 'old',
        status: 'completed',
        terminalPaneKey: 'pane-old',
        terminalPtyId: 'pty-old',
        dispatchedAt: 100
      }),
      makeRun({
        id: 'new',
        status: 'dispatched',
        terminalPaneKey: 'pane-new',
        terminalPtyId: 'pty-new',
        dispatchedAt: 200
      })
    ]
    expect(
      classify(runs, {
        'pane-old': { state: 'done', agentType: 'claude' },
        'pane-new': { state: 'done', agentType: 'claude' }
      })
    ).toEqual({ kind: 'busy', session: 'pane-new' })
  })

  it('reuses a live idle pane whose newest run stopped on a sign-in prompt, but not other failures', () => {
    const done = { pane: { state: 'done' as const, agentType: 'claude' as const } }
    const olderCompleted = makeRun({ id: 'old', status: 'completed', dispatchedAt: 100 })
    const signInBlocked = makeRun({
      id: 'new',
      status: 'dispatch_failed',
      error: 'Automation agent is blocked: agent-sign-in-prompt.',
      dispatchedAt: 200
    })
    expect(classify([olderCompleted, signInBlocked], done)).toEqual({
      kind: 'reuse',
      session: 'pane'
    })
    expect(
      classify(
        [
          olderCompleted,
          makeRun({
            id: 'new',
            status: 'dispatch_failed',
            error: 'Automation agent is blocked: agent-hooks-review-prompt.',
            dispatchedAt: 200
          })
        ],
        done
      )
    ).toEqual({ kind: 'none' })
    expect(
      classify(
        [
          olderCompleted,
          makeRun({
            id: 'new',
            status: 'dispatch_failed',
            errorCode: 'agentNoCompletion',
            error: 'Automation agent did not report completion.',
            dispatchedAt: 200
          })
        ],
        done
      )
    ).toEqual({ kind: 'none' })
    expect(
      classify(
        [
          olderCompleted,
          makeRun({
            id: 'new',
            status: 'dispatch_failed',
            errorCode: 'agentNoCompletion',
            error: 'Automation agent is blocked: agent-sign-in-prompt.',
            dispatchedAt: 200
          })
        ],
        done
      )
    ).toEqual({ kind: 'none' })
  })
})

describe('automation terminal reuse of a pane its last run left watching', () => {
  const lead = { stateStartedAt: 1 }

  it('never reuses a pane whose agent is working, missing mainAgent, or about to wake', () => {
    expect(
      reuse('repo::C:/app', 'repo::C:/app', {
        state: 'working',
        workingMode: 'monitoring',
        agentType: 'claude',
        mainAgent: { ...lead, state: 'working' }
      })
    ).toEqual({ kind: 'busy', session: 'session' })
    expect(
      reuse('repo::C:/app', 'repo::C:/app', {
        state: 'working',
        workingMode: 'monitoring',
        agentType: 'claude'
      })
    ).toEqual({ kind: 'busy', session: 'session' })
    expect(
      reuse('repo::C:/app', 'repo::C:/app', {
        state: 'working',
        agentType: 'claude',
        mainAgent: { ...lead, state: 'done' }
      })
    ).toEqual({ kind: 'busy', session: 'session' })
    expect(
      reuse('repo::C:/app', 'repo::C:/app', {
        state: 'working',
        workingMode: 'monitoring',
        agentType: 'claude',
        mainAgent: { ...lead, state: 'done' },
        claudeTaskWakeupPending: 'notification'
      })
    ).toEqual({ kind: 'busy', session: 'session' })
  })
})
