import { describe, expect, it } from 'vitest'
import { agentJournalSubmissionKey } from '../../../agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalRenderItem } from '../../../agent-session/journal/agent-session-journal-types'
import type { AgentSessionLatestTurn } from '../../../agent-session/agent-session-wire'
import {
  isAgentNetworkFailureText,
  isNativeChatNetworkCutAutoContinuable,
  latestNativeChatNetworkFailureCut,
  NATIVE_CHAT_NETWORK_CONTINUE_MAX_AGE_MS
} from './native-chat-network-failure-cut'

const TURN = 'turn-1'
const ENOTFOUND = "API Error: Can't reach the API server — check your internet or DNS (ENOTFOUND)"

function latestTurn(outcome: 'failure' | 'success'): AgentSessionLatestTurn {
  return {
    itemId: TURN,
    observedAt: 1000,
    turn: { turnId: 't', state: 'completed', outcome, completedAt: 1500 }
  }
}

function errorRow(text: string, tone = 'error'): AgentJournalRenderItem {
  return {
    itemId: 'error-row',
    revision: 1,
    sequence: 200,
    observedAt: 1500,
    turnScope: { kind: 'turn', turnItemId: TURN },
    body: { kind: 'status', tone, text }
  }
}

const sendRow: AgentJournalRenderItem = {
  itemId: agentJournalSubmissionKey('send-1'),
  revision: 1,
  sequence: 201,
  observedAt: 2000,
  body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'next' }] }
}

describe('isAgentNetworkFailureText', () => {
  it('knows lost-connection errors', () => {
    expect(isAgentNetworkFailureText(ENOTFOUND)).toBe(true)
    expect(isAgentNetworkFailureText('API Error: Connection error.')).toBe(true)
    expect(isAgentNetworkFailureText('API Error: Connection closed mid-response')).toBe(true)
    expect(
      isAgentNetworkFailureText(
        'API Error: Your computer went to sleep mid-response. The response above may be incomplete.'
      )
    ).toBe(true)
    expect(
      isAgentNetworkFailureText('request failed: getaddrinfo EAI_AGAIN api.anthropic.com')
    ).toBe(true)
  })

  it('leaves other API errors alone', () => {
    expect(isAgentNetworkFailureText('API Error: 400 invalid_request_error')).toBe(false)
    expect(isAgentNetworkFailureText('API Error: 529 Overloaded')).toBe(false)
  })
})

describe('latestNativeChatNetworkFailureCut', () => {
  it('finds a failed turn whose error row says the API could not be reached', () => {
    expect(
      latestNativeChatNetworkFailureCut([errorRow(ENOTFOUND)], [], latestTurn('failure'))
    ).toEqual({ turnItemId: TURN, rowItemId: 'error-row', turnEndedAt: 1500 })
  })

  it('ignores other errors, warnings and successful turns', () => {
    expect(
      latestNativeChatNetworkFailureCut([errorRow('API Error: 500')], [], latestTurn('failure'))
    ).toBeNull()
    expect(
      latestNativeChatNetworkFailureCut([errorRow(ENOTFOUND, 'warning')], [], latestTurn('failure'))
    ).toBeNull()
    expect(
      latestNativeChatNetworkFailureCut([errorRow(ENOTFOUND)], [], latestTurn('success'))
    ).toBeNull()
  })

  it('is gone once something was sent after the failed turn', () => {
    expect(
      latestNativeChatNetworkFailureCut([errorRow(ENOTFOUND), sendRow], [], latestTurn('failure'))
    ).toBeNull()
  })
})

describe('isNativeChatNetworkCutAutoContinuable', () => {
  const cut = { turnItemId: TURN, rowItemId: 'error-row', turnEndedAt: 1000 }
  it('continues by itself only within a day of the failure', () => {
    expect(isNativeChatNetworkCutAutoContinuable(cut, 1000 + 60_000)).toBe(true)
    expect(
      isNativeChatNetworkCutAutoContinuable(cut, 1000 + NATIVE_CHAT_NETWORK_CONTINUE_MAX_AGE_MS + 1)
    ).toBe(false)
  })
})
