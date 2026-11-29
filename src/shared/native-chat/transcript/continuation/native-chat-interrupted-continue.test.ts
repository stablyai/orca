import { describe, expect, it } from 'vitest'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../agent-session/journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../../../agent-session/journal/agent-session-journal-item-key'
import { latestNativeChatOrcaStopCut } from './native-chat-orca-stop-cut'
import {
  askNativeChatInterruptedContinue,
  nativeChatInterruptedContinueState
} from './native-chat-interrupted-continue'

function row(
  itemId: string,
  sequence: number,
  body: AgentJournalRenderItem['body'],
  turnItemId?: string
): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence,
    observedAt: sequence,
    body,
    ...(turnItemId ? { turnScope: { kind: 'turn' as const, turnItemId } } : {})
  }
}

// A turn Orca's update stopped, then the Continue the person asked for.
const stopped = [
  row('turn-1', 1, {
    kind: 'turn',
    turnId: 't1',
    state: 'interrupted',
    userItemId: 'u1',
    startedAt: 1,
    requestedAt: 1
  }),
  row(
    'stop-1',
    2,
    {
      kind: 'status',
      text: 'Orca restarted to update.',
      tone: 'warning',
      orcaStop: { cause: 'update' }
    } as AgentJournalRenderItem['body'],
    'turn-1'
  ),
  row(agentJournalSubmissionKey('continue-1'), 3, {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: 'Continue where you left off.' }]
  })
]

function sentContinue(
  dispatchState: AgentJournalSubmission['dispatchState'],
  rejection?: AgentJournalSubmission['rejection']
): AgentJournalSubmission {
  return {
    clientMessageId: 'continue-1',
    fence: 1,
    payloadFingerprint: 'continue',
    dispatchState,
    providerItemId: null,
    reason: dispatchState === 'rejected' ? 'Claude stopped before it started.' : null,
    ...(rejection ? { rejection } : {}),
    submittedAt: 3,
    resolvedAt: dispatchState === 'pending' ? null : 4
  }
}

const capability = 'supported' as const

describe('Continue on a stopped turn whose accepted start a custom Command refused', () => {
  it('keeps the cut, since the Continue reached no agent; any other refusal still ends it', () => {
    const commandStopped = sentContinue('rejected', { kind: 'agentCommandExited' })
    expect(latestNativeChatOrcaStopCut(stopped, [commandStopped])).toEqual({
      turnItemId: 'turn-1',
      cause: 'update'
    })
    expect(
      latestNativeChatOrcaStopCut(stopped, [sentContinue('rejected', { kind: 'providerFailed' })])
    ).toBeNull()
  })

  it('offers Continue again once that refusal lands, not while the Continue is on its way', () => {
    const asked = askNativeChatInterruptedContinue('turn-1', [])
    const cut = { turnItemId: 'turn-1', cause: 'update' as const }
    const offered = (submissions: AgentJournalSubmission[]) =>
      nativeChatInterruptedContinueState({
        capability,
        cut,
        isWorking: false,
        resuming: false,
        attempt: asked,
        submissions
      }).offeredTurnItemId
    expect(offered([])).toBeNull()
    expect(offered([sentContinue('rejected', { kind: 'agentCommandExited' })])).toBe('turn-1')
    // The second Continue is its own attempt: hidden again until the journal answers it.
    const again = askNativeChatInterruptedContinue('turn-1', [
      sentContinue('rejected', { kind: 'agentCommandExited' })
    ])
    expect(
      nativeChatInterruptedContinueState({
        capability,
        cut,
        isWorking: false,
        resuming: false,
        attempt: again,
        submissions: [sentContinue('rejected', { kind: 'agentCommandExited' })]
      }).offeredTurnItemId
    ).toBeNull()
  })
})
