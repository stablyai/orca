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
