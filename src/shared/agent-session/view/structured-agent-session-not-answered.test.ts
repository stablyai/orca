import { describe, expect, it } from 'vitest'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../journal/agent-session-journal-types'
import { projectStructuredAgentSessionMessages } from './structured-agent-session-message-projection'

function sent(id: string, sequence: number): AgentJournalRenderItem {
  return {
    itemId: `orca:${id}`,
    revision: 0,
    sequence,
    observedAt: sequence,
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: `text of ${id}` }] },
    turnScope: { kind: 'thread' }
  }
}

function accepted(id: string, notAnswered?: string): AgentJournalSubmission {
  return {
    clientMessageId: id,
    fence: 1,
    payloadFingerprint: id,
    dispatchState: 'accepted',
    providerItemId: null,
    reason: null,
    submittedAt: 1,
    resolvedAt: 2,
    ...(notAnswered ? { notAnswered } : {})
  }
}

function drawn(submissions: AgentJournalSubmission[]) {
  const items = submissions.map((submission, index) => sent(submission.clientMessageId, index + 1))
  return projectStructuredAgentSessionMessages(items, [], submissions).map((message) => ({
    id: message.id,
    notAnswered: message.notAnswered
  }))
}

describe('a steer a Stop or a close cut off', () => {
  it('draws where it was sent, marked not answered', () => {
    expect(drawn([accepted('m1'), accepted('m2', 'stop'), accepted('m3', 'close')])).toEqual([
      { id: 'orca:m1', notAnswered: undefined },
      { id: 'orca:m2', notAnswered: 'stop' },
      { id: 'orca:m3', notAnswered: 'close' }
    ])
  })

  it('ignores a marker value it does not know, and a marker on a send not accepted', () => {
    const later = accepted('m2', 'something-new')
    const pending: AgentJournalSubmission = {
      ...accepted('m3', 'stop'),
      dispatchState: 'pending',
      resolvedAt: null
    }
    expect(drawn([accepted('m1'), later, pending]).map((row) => row.notAnswered)).toEqual([
      undefined,
      undefined,
      undefined
    ])
  })
})
