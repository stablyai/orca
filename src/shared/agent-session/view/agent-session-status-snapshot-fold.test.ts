import { describe, expect, it } from 'vitest'
import type { AgentSessionStatusSummary } from '../agent-session-wire'
import { runtimePermissionReport } from '../options/permissions/structured-agent-session-permission-option'
import {
  foldAgentSessionStatusEvent,
  revokeAgentSessionStatusLive,
  type AgentSessionStatusSnapshot
} from './agent-session-status-snapshot-fold'

const summary = (
  runtimePermission: AgentSessionStatusSummary['runtimePermission']
): AgentSessionStatusSummary => ({
  sessionId: 's1',
  workspaceId: 'w1',
  agent: 'claude',
  status: null,
  latestPrompt: '',
  updatedAt: 1,
  runtimePermission
})

const fold = (
  snapshot: AgentSessionStatusSnapshot,
  runtimePermission: AgentSessionStatusSummary['runtimePermission']
): AgentSessionStatusSnapshot =>
  foldAgentSessionStatusEvent(snapshot, { type: 'status', session: summary(runtimePermission) })

describe('runtime permission report in the status fold', () => {
  it('keeps a released child report until a newer child reports', () => {
    const ran = fold(new Map(), { fence: 3, mode: 'full-access' })
    const released = fold(ran, null)
    expect(runtimePermissionReport(released.get('s1'), 2)).toBe('full-access')

    const lostContact = revokeAgentSessionStatusLive(released)
    expect(runtimePermissionReport(lostContact.get('s1'), 2)).toBe('full-access')

    const nextChild = fold(lostContact, { fence: 5, mode: 'ask' })
    expect(runtimePermissionReport(nextChild.get('s1'), 2)).toBe('ask')
    expect(runtimePermissionReport(fold(nextChild, { fence: 7, mode: null }).get('s1'), 2)).toBe(
      null
    )
  })
})
