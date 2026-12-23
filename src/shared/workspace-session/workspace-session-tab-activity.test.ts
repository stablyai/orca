import { describe, expect, it } from 'vitest'
import type { AgentSessionSleepFields } from '../agent-session/view/agent-session-status-slept-at'
import { toSshExecutionHostId } from '../execution-host/execution-host'
import type { Tab } from '../workspace-layout/tab-groups/tab-types'
import { composeWorktreeHostIdentity } from '../worktree/host-qualified-identity'
import { getWorkspaceSessionTabActivityIds } from './workspace-session-tab-activity'

function chatTab(worktreeId: string, sessionId: string): Tab {
  return {
    id: `chat-${sessionId}`,
    entityId: sessionId,
    groupId: 'group',
    worktreeId,
    contentType: 'agent-session',
    agentSessionAgent: 'claude',
    label: 'Chat',
    customLabel: null,
    color: null,
    sortOrder: 0,
    createdAt: 0
  }
}

describe('getWorkspaceSessionTabActivityIds', () => {
  it('does not apply a local Sleep mark to the same chat ID under a different host key', () => {
    const tab = chatTab('wt', 'session')
    const activity = (key: string) =>
      getWorkspaceSessionTabActivityIds({ unifiedTabs: { [key]: [tab] } }, () => ({ sleptAt: 100 }))

    expect(activity(composeWorktreeHostIdentity('local', 'wt'))).toEqual(new Set())
    expect(activity(composeWorktreeHostIdentity(toSshExecutionHostId('other'), 'wt'))).toEqual(
      new Set(['wt'])
    )
    expect(activity(composeWorktreeHostIdentity(undefined, 'wt'))).toEqual(new Set(['wt']))
  })

  it('drops a workspace whose only chats the host slept, like the desktop sidebar', () => {
    const summaries = new Map<string, AgentSessionSleepFields>([
      ['slept', { sleptAt: 100 }],
      ['slept-then-resumed', { sleptAt: 100, hostExecutionOwned: true }],
      ['awake', {}]
    ])
    const session = {
      browserTabsByWorktree: {},
      unifiedTabs: {
        'wt-slept': [chatTab('wt-slept', 'slept')],
        'wt-resumed': [chatTab('wt-resumed', 'slept-then-resumed')],
        'wt-mixed': [chatTab('wt-mixed', 'slept'), chatTab('wt-mixed', 'awake')],
        'wt-unknown': [chatTab('wt-unknown', 'unknown')]
      }
    }

    expect(getWorkspaceSessionTabActivityIds(session, (id) => summaries.get(id))).toEqual(
      new Set(['wt-resumed', 'wt-mixed', 'wt-unknown'])
    )
  })
})
