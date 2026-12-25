import { expect, it } from 'vitest'
import {
  deserializeAgentStatusSubject,
  makeStructuredAgentStatusSubject,
  parseAgentStatusExecutionScope,
  serializeAgentStatusSubject
} from './agent-status-subject'

const scope = (workspaceId: string) => ({
  executionHostId: 'local' as const,
  wslDistro: null,
  workspaceId,
  workspaceKind: 'folder' as const
})

it('keeps the trailing space of a workspace folder through the subject key', () => {
  const subject = makeStructuredAgentStatusSubject(scope('repo::/tmp/trailing '), 'session-1')

  expect(deserializeAgentStatusSubject(serializeAgentStatusSubject(subject))).toEqual({
    kind: 'structured-session',
    executionHostId: 'local',
    wslDistro: null,
    workspaceId: 'repo::/tmp/trailing ',
    workspaceKind: 'folder',
    sessionId: 'session-1'
  })
})

it.each(['wt-1 ', ' repo::/x', 'repo:: ', '::/x ', 'repo::/x\n', 'repo::/x\0 '])(
  'rejects the workspace id %j',
  (workspaceId) => {
    expect(parseAgentStatusExecutionScope(scope(workspaceId))).toBeNull()
  }
)
