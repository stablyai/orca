import { expect, it } from 'vitest'
import { automationResultNoteBody } from '../../../bots/automations/bot-automation-result-note'
import { structuredAttentionReadObservation } from '../structured-attention-read-observation'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../journal/agent-session-journal-types'
import {
  EMPTY_STRUCTURED_AGENT_SESSION,
  reduceStructuredAgentSession,
  type StructuredAgentSessionState
} from './structured-agent-session-reducer'

it('observes a Home result even when a status ends the same batch', () => {
  const before = {
    ...EMPTY_STRUCTURED_AGENT_SESSION,
    epoch: 'home',
    cursor: { epoch: 'home', sequence: 1 }
  }
  const progress: AgentJournalRenderItem = {
    itemId: 'progress',
    sequence: 3,
    observedAt: 3,
    revision: 1,
    body: { kind: 'status', text: 'Progress' }
  }
  const result = {
    ...progress,
    itemId: 'result',
    sequence: 2,
    body: automationResultNoteBody({
      automationId: 'daily',
      automationName: 'Daily',
      botName: 'Builder',
      runId: 'run',
      trigger: 'schedule',
      outcome: 'finished',
      result: 'Done',
      at: 2
    })
  }
  const apply = (
    state: StructuredAgentSessionState,
    items: AgentJournalRenderItem[],
    sequence = 3
  ) =>
    reduceStructuredAgentSession(state, {
      type: 'event',
      event: {
        type: 'batch',
        sessionId: 'home',
        batch: {
          cursor: { epoch: 'home', sequence },
          items,
          submissions: [],
          removedItemIds: []
        }
      }
    })
  const batch = apply(before, [result, progress])
  expect(batch.lastAutomationResultId).toBe('result')
  const observed = structuredAttentionReadObservation(batch)
  // Bounded frames hold the prior cursor until the final part of a batch.
  const first = apply(before, [result], 1)
  expect(structuredAttentionReadObservation(first)).toBe(structuredAttentionReadObservation(before))
  const covered = apply(first, [progress])
  expect(structuredAttentionReadObservation(covered)).toBe(observed)
  expect(
    structuredAttentionReadObservation(
      apply(covered, [{ ...progress, itemId: 'later', sequence: 4 }], 4)
    )
  ).toBe(observed)
  expect(
    apply(
      { ...first, pendingAutomationResult: { itemId: 'stale', sequence: 2, epoch: 'previous' } },
      [progress]
    ).lastAutomationResultId
  ).toBeUndefined()
  expect(observed).not.toBe(structuredAttentionReadObservation(before))
  expect(observed).toBe(structuredAttentionReadObservation(apply(before, [result])))
  expect(structuredAttentionReadObservation(apply(before, [progress]))).toBe(
    structuredAttentionReadObservation(before)
  )
})

it('keeps settled sends when a page confirms a different send mid-batch', () => {
  const cursor = (sequence: number) => ({ epoch: 'e', sequence })
  const prompt = (itemId: string, sequence: number): AgentJournalRenderItem => ({
    itemId,
    sequence,
    revision: 0,
    observedAt: sequence,
    body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: itemId }] }
  })
  const pending = (clientMessageId: string, submittedAt: number): AgentJournalSubmission => ({
    clientMessageId,
    submittedAt,
    fence: 1,
    payloadFingerprint: clientMessageId,
    dispatchState: 'pending',
    providerItemId: null,
    reason: null,
    resolvedAt: null
  })
  const first = pending('a', 1)
  const second = pending('b', 2)
  const third = pending('c', 3)
  // A split batch can carry dispatches ahead of its cursor until the final frame arrives.
  const live: StructuredAgentSessionState = {
    ...EMPTY_STRUCTURED_AGENT_SESSION,
    epoch: 'e',
    cursor: cursor(4),
    hasOlder: true,
    items: [prompt('anchor', 4), prompt('orca:b', 7)],
    submissions: [
      { ...first, dispatchState: 'accepted', providerItemId: 'provider-a', resolvedAt: 6 },
      { ...second, dispatchState: 'rejected', reason: 'declined', resolvedAt: 7 },
      third
    ]
  }
  const next = reduceStructuredAgentSession(live, {
    type: 'older-page',
    requestedCursor: cursor(4),
    page: {
      sessionId: 's',
      epoch: 'e',
      direction: 'before',
      liveCursor: cursor(5),
      items: [prompt('orca:a', 1), prompt('orca:b', 2), prompt('orca:c', 3)],
      removedItemIds: [],
      submissions: [
        first,
        second,
        { ...third, dispatchState: 'accepted', providerItemId: 'provider-c', resolvedAt: 5 }
      ],
      window: { oldest: cursor(1), newest: cursor(3), nextCursor: cursor(1) },
      hasOlder: false,
      hasNewer: true
    }
  })
  expect(next.submissions).toMatchObject([
    { clientMessageId: 'a', dispatchState: 'accepted', providerItemId: 'provider-a' },
    { clientMessageId: 'b', dispatchState: 'rejected' },
    { clientMessageId: 'c', dispatchState: 'accepted', providerItemId: 'provider-c' }
  ])
  expect(next.items.map((item) => [item.itemId, item.sequence])).toEqual([
    ['orca:a', 1],
    ['orca:c', 3],
    ['anchor', 4],
    ['orca:b', 7]
  ])
})
