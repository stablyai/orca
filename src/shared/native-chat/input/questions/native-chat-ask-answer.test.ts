import { describe, expect, it } from 'vitest'
import type { AgentJournalSubmission } from '../../../agent-session/journal/agent-session-journal-types'
import { STRUCTURED_AGENT_SESSION_SUBMISSION_MISSING } from '../../../agent-session/requests/structured-agent-session-send-evidence'
import {
  nativeChatAnswerGivenBack,
  nativeChatAnswerRecorded,
  type NativeChatAnswerOperation,
  type NativeChatAnswerSource
} from './native-chat-ask-answer'

const sent: NativeChatAnswerOperation = { clientMessageId: 'answer-1', inFlight: false }

const submission = (
  dispatchState: AgentJournalSubmission['dispatchState'],
  link: Partial<Pick<AgentJournalSubmission, 'clientMessageId' | 'queuedMessageId' | 'reason'>> = {}
): AgentJournalSubmission => ({
  clientMessageId: 'answer-1',
  fence: 1,
  payloadFingerprint: 'answer',
  dispatchState,
  providerItemId: null,
  reason: null,
  submittedAt: 1,
  resolvedAt: dispatchState === 'pending' ? null : 2,
  ...link
})

const source = (over: Partial<NativeChatAnswerSource> = {}): NativeChatAnswerSource => ({
  submissions: [],
  queuedCards: [],
  working: false,
  ...over
})

describe('nativeChatAnswerGivenBack', () => {
  it('holds an answer the agent may still get', () => {
    // Recorded, with the receipt past the view: nothing in view yet.
    expect(nativeChatAnswerGivenBack(sent, source())).toBe(false)
    // Accepted before its delivered row rendered, even after the turn ended.
    expect(nativeChatAnswerGivenBack(sent, source({ submissions: [submission('accepted')] }))).toBe(
      false
    )
    expect(nativeChatAnswerGivenBack(sent, source({ submissions: [submission('pending')] }))).toBe(
      false
    )
    // A send still out has no message to judge yet.
    expect(nativeChatAnswerGivenBack({ inFlight: true }, source())).toBe(false)
  })

  it('gives a rejected answer back, judged by its newest attempt', () => {
    expect(nativeChatAnswerGivenBack(sent, source({ submissions: [submission('rejected')] }))).toBe(
      true
    )
    const handedOff = submission('pending', {
      clientMessageId: 'handoff-1',
      queuedMessageId: 'answer-1'
    })
    expect(
      nativeChatAnswerGivenBack(sent, source({ submissions: [submission('rejected'), handedOff] }))
    ).toBe(false)
  })

  it('gives a queued answer back once its card is gone with no handoff', () => {
    const queued: NativeChatAnswerOperation = { ...sent, queued: true }
    const card: NonNullable<NativeChatAnswerSource['queuedCards']>[number] = {
      messageId: 'answer-1',
      hold: 'turn'
    }
    expect(nativeChatAnswerGivenBack(queued, source({ queuedCards: [card] }))).toBe(false)
    const handedOff = submission('accepted', {
      clientMessageId: 'handoff-1',
      queuedMessageId: 'answer-1'
    })
    expect(nativeChatAnswerGivenBack(queued, source({ submissions: [handedOff] }))).toBe(false)
    expect(nativeChatAnswerGivenBack(queued, source())).toBe(true)
  })

  it('gives an answer in doubt back once the turn is over', () => {
    const unconfirmed: NativeChatAnswerOperation = { ...sent, unconfirmed: true }
    const inDoubt: {
      operation: NativeChatAnswerOperation
      submissions: AgentJournalSubmission[]
    }[] = [
      { operation: sent, submissions: [submission('unknown')] },
      {
        operation: sent,
        submissions: [
          submission('unknown', { reason: STRUCTURED_AGENT_SESSION_SUBMISSION_MISSING })
        ]
      },
      { operation: unconfirmed, submissions: [] }
    ]
    for (const { operation, submissions } of inDoubt) {
      expect(nativeChatAnswerGivenBack(operation, source({ submissions, working: true }))).toBe(
        false
      )
      expect(nativeChatAnswerGivenBack(operation, source({ submissions }))).toBe(true)
    }
  })
})

describe('nativeChatAnswerRecorded', () => {
  it('hides a question only while the journal holds its answer', () => {
    const handedOff = submission('pending', {
      clientMessageId: 'handoff-1',
      queuedMessageId: 'answer-1'
    })
    expect(nativeChatAnswerRecorded(sent, [submission('pending')])).toBe(true)
    expect(nativeChatAnswerRecorded(sent, [submission('accepted')])).toBe(true)
    expect(nativeChatAnswerRecorded(sent, [submission('rejected'), handedOff])).toBe(true)
    // Hiding any of these would lose the answer from view.
    expect(nativeChatAnswerRecorded(sent, [])).toBe(false)
    expect(nativeChatAnswerRecorded(sent, [submission('rejected')])).toBe(false)
    expect(nativeChatAnswerRecorded(sent, [submission('unknown')])).toBe(false)
  })
})
