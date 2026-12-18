import { describe, expect, it } from 'vitest'
import {
  buildTrayAgentPanelSnapshot,
  type TrayAgentPanelAgentRow,
  type TrayAgentPanelInput
} from './tray-agent-panel-model'

const PANE = 'tab-1:0b6c3f2e-4d1a-4c7b-9e2f-1a2b3c4d5e6f'

function finished(overrides: Partial<TrayAgentPanelAgentRow> = {}): TrayAgentPanelAgentRow {
  return {
    paneKey: PANE,
    parentPaneKey: null,
    state: 'done',
    updatedAt: 2_000,
    stateStartedAt: 2_000,
    toolName: null,
    toolInput: null,
    interrupted: false,
    displayName: null,
    taskTitle: null,
    prompt: 'fix it',
    agentType: 'claude',
    ...overrides
  }
}

function finishedCount(
  row: TrayAgentPanelAgentRow,
  verdicts: Pick<TrayAgentPanelInput, 'unreadPaneKeys' | 'listedPanes'>
): number {
  return buildTrayAgentPanelSnapshot({
    worktrees: [
      {
        worktreeId: 'repo-1::/repo',
        repoId: 'repo-1',
        repo: 'repo',
        branch: 'main',
        isArchived: false,
        displayName: 'repo',
        agents: [row]
      }
    ],
    collapsedProjectKeys: new Set(),
    hostLabel: () => null,
    now: 3_000,
    ...verdicts
  }).counts.done
}

describe('buildTrayAgentPanelSnapshot finished turns', () => {
  it('hides a turn the last verdict saw as read', () => {
    expect(
      finishedCount(finished(), {
        unreadPaneKeys: new Set(),
        listedPanes: new Map([[PANE, 2_000]])
      })
    ).toBe(0)
  })

  it('lists a turn that finished after the last verdict, as when the window closed first', () => {
    expect(
      finishedCount(finished({ stateStartedAt: 2_500 }), {
        unreadPaneKeys: new Set(),
        listedPanes: new Map([[PANE, 2_000]])
      })
    ).toBe(1)
  })

  it('falls back to the server window for a server turn finished after the verdict', () => {
    const verdicts = { unreadPaneKeys: new Set<string>(), listedPanes: new Map([[PANE, 2_000]]) }
    expect(finishedCount(finished({ stateStartedAt: 2_500, serverUnread: false }), verdicts)).toBe(
      0
    )
    expect(finishedCount(finished({ stateStartedAt: 2_500, serverUnread: true }), verdicts)).toBe(1)
  })

  it('leaves out a local turn this desktop never listed', () => {
    expect(finishedCount(finished(), { unreadPaneKeys: new Set(), listedPanes: new Map() })).toBe(0)
  })
})
