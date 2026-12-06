import { expect, it } from 'vitest'
import { selectOpenSessionTarget } from './plugin-open-session-target.ts'

const workspaceId = 'repo::/worktree'
const chat = {
  id: 'chat-tab',
  worktreeId: workspaceId,
  contentType: 'agent-session',
  entityId: 'chat-session'
}
const terminal = {
  id: 'terminal-tab',
  worktreeId: workspaceId,
  contentType: 'terminal',
  entityId: 'terminal-tab'
}
const paneKey = 'terminal-tab:123e4567-e89b-42d3-a456-426614174000'
const status = { paneKey, worktreeId: workspaceId, orcaSessionId: 'terminal-session' }

it('focus target is restricted to the named open session in its workspace', () => {
  const state = { tabs: [chat, terminal], statuses: [status] }
  expect(selectOpenSessionTarget(state, workspaceId, 'chat-session')).toEqual({
    kind: 'chat',
    tabId: 'chat-tab'
  })
  expect(selectOpenSessionTarget(state, workspaceId, 'terminal-session')).toEqual({
    kind: 'terminal',
    tabId: 'terminal-tab',
    paneKey
  })
  expect(selectOpenSessionTarget(state, 'other-workspace', 'chat-session')).toBeNull()
  expect(selectOpenSessionTarget(state, workspaceId, 'closed-session')).toBeNull()
  expect(
    selectOpenSessionTarget(
      { ...state, statuses: [{ ...status, paneKey: 'other-tab:leaf' }] },
      workspaceId,
      'terminal-session'
    )
  ).toBeNull()
})

it('selects only the session tab on the requested execution host', () => {
  const twins = [
    { ...chat, id: 'chat-local', executionHostId: 'local' },
    { ...chat, id: 'chat-remote', executionHostId: 'runtime:remote' },
    { ...terminal, id: 'terminal-local', executionHostId: 'local' },
    { ...terminal, id: 'terminal-remote', executionHostId: 'runtime:remote' }
  ]
  const statuses = [
    { ...status, paneKey: `terminal-local:${paneKey.split(':')[1]}` },
    { ...status, paneKey: `terminal-remote:${paneKey.split(':')[1]}` }
  ]
  expect(
    selectOpenSessionTarget({ tabs: twins, statuses }, workspaceId, 'chat-session', [
      'runtime:remote'
    ])
  ).toEqual({ kind: 'chat', tabId: 'chat-remote' })
  expect(
    selectOpenSessionTarget({ tabs: twins, statuses }, workspaceId, 'terminal-session', [
      'runtime:remote'
    ])
  ).toEqual({ kind: 'terminal', tabId: 'terminal-remote', paneKey: statuses[1].paneKey })
})

it('rejects a terminal status whose pane leaf is no longer in the open tab', () => {
  expect(
    selectOpenSessionTarget(
      {
        tabs: [terminal],
        statuses: [status],
        leafIdsByTabId: { 'terminal-tab': [] }
      },
      workspaceId,
      'terminal-session'
    )
  ).toBeNull()
})
