import { expect, it } from 'vitest'
import type {
  AgentJournalRenderItem,
  AgentJournalResolution,
  AgentJournalSubmission
} from '../journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../journal/agent-session-journal-item-key'
import { structuredAgentSessionAgentStatus } from './structured-agent-session-agent-status'
import {
  projectStructuredAgentSessionStatusState,
  projectStructuredAgentSessionStatusSummary
} from './structured-agent-session-projection'

const resolution: AgentJournalResolution = {
  state: 'pending',
  selectedOptionId: null,
  resolvedBy: null,
  resolvedAt: null
}
const request: AgentJournalRenderItem = {
  itemId: 'u1',
  revision: 1,
  sequence: 1,
  observedAt: 1,
  body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Pick one' }] }
}
const question: AgentJournalRenderItem = {
  itemId: 'q1',
  revision: 1,
  sequence: 2,
  observedAt: 2,
  body: { kind: 'question', question: 'Which one?', options: [], resolution }
}
const approval: AgentJournalRenderItem = {
  itemId: 'a1',
  revision: 1,
  sequence: 3,
  observedAt: 3,
  body: { kind: 'approval', title: 'Run command', detail: null, options: [], resolution }
}

function leadState(items: AgentJournalRenderItem[]): string {
  const summary = projectStructuredAgentSessionStatusSummary(items)
  expect(summary.status).toBe('attention')
  return structuredAgentSessionAgentStatus({ ...summary, status: 'attention' }).mainAgent.state
}

it('waits on an open question like a terminal question, and blocks on any open approval', () => {
  expect(leadState([request, question])).toBe('waiting')
  expect(leadState([request, approval])).toBe('blocked')
  expect(leadState([request, question, approval])).toBe('blocked')
})

const message = (itemId: string, sequence: number, at: number, text: string) => ({
  itemId,
  revision: 1,
  sequence,
  observedAt: at,
  body: {
    kind: 'message' as const,
    role: 'user' as const,
    blocks: [{ type: 'text' as const, text }]
  }
})
const commandMessage = (itemId: string, sequence: number, at: number): AgentJournalRenderItem => ({
  ...message(itemId, sequence, at, '/compact'),
  body: { ...message(itemId, sequence, at, '/compact').body, command: { name: 'compact' } }
})
const pendingSubmission = (id: string, at: number, sequence: number): AgentJournalSubmission => ({
  clientMessageId: id,
  fence: 1,
  payloadFingerprint: 'fp',
  dispatchState: 'pending',
  providerItemId: null,
  reason: null,
  submittedAt: at,
  resolvedAt: null,
  handoverRecorded: true,
  acceptedSequence: sequence
})

it('marks running and waiting /compact work command-only at its own time', () => {
  const previous: AgentJournalRenderItem[] = [
    message('u1', 1, 100, 'Fix it'),
    {
      itemId: 't1',
      revision: 1,
      sequence: 2,
      observedAt: 200,
      body: {
        kind: 'turn',
        turnId: 't1',
        state: 'completed',
        outcome: 'success',
        userItemId: 'u1',
        requestedAt: 100,
        startedAt: 110,
        completedAt: 200
      }
    }
  ]
  const commandId = agentJournalSubmissionKey('c1')
  const running = projectStructuredAgentSessionStatusSummary([
    ...previous,
    commandMessage(commandId, 3, 500),
    {
      itemId: 'compact-turn',
      revision: 1,
      sequence: 4,
      observedAt: 500,
      body: {
        kind: 'turn',
        turnId: 'compact:c1',
        state: 'running',
        userItemId: commandId,
        requestedAt: 500,
        startedAt: 500
      }
    }
  ])
  expect(running).toMatchObject({ status: 'working', commandOnly: true, statusStartedAt: 500 })

  const waiting = projectStructuredAgentSessionStatusSummary(
    [...previous, commandMessage(commandId, 3, 500)],
    [pendingSubmission('c1', 500, 3)]
  )
  expect(waiting).toMatchObject({ status: 'working', commandOnly: true, statusStartedAt: 500 })

  const realId = agentJournalSubmissionKey('r1')
  const realRunning = projectStructuredAgentSessionStatusSummary([
    ...previous,
    message(realId, 3, 600, 'More'),
    {
      itemId: 't2',
      revision: 1,
      sequence: 4,
      observedAt: 600,
      body: {
        kind: 'turn',
        turnId: 't2',
        state: 'running',
        userItemId: realId,
        requestedAt: 600,
        startedAt: 600
      }
    }
  ])
  expect(realRunning.status).toBe('working')
  expect(realRunning.commandOnly).toBeUndefined()
  expect(realRunning.statusStartedAt).toBe(600)
  const realWaiting = projectStructuredAgentSessionStatusSummary(
    [...previous, message(realId, 3, 600, 'More')],
    [pendingSubmission('r1', 600, 3)]
  )
  expect(realWaiting.status).toBe('working')
  expect(realWaiting.commandOnly).toBeUndefined()
})

it('keeps command-only across a context clear with no earlier request', () => {
  const clear: AgentJournalRenderItem = {
    itemId: 'clear',
    revision: 1,
    sequence: 1,
    observedAt: 300,
    body: {
      kind: 'status',
      text: '',
      contextClear: { operationId: 'clear-1', afterFence: 1, clearedAt: 300 }
    }
  }
  const commandId = agentJournalSubmissionKey('c1')
  const running = projectStructuredAgentSessionStatusState([
    clear,
    commandMessage(commandId, 2, 500),
    {
      itemId: 'compact-turn',
      revision: 1,
      sequence: 3,
      observedAt: 500,
      body: {
        kind: 'turn',
        turnId: 'compact:c1',
        state: 'running',
        userItemId: commandId,
        requestedAt: 500,
        startedAt: 500
      }
    }
  ])
  expect(running.latestRequest).toBeNull()
  expect(running.summary).toMatchObject({
    status: 'working',
    commandOnly: true,
    statusStartedAt: 500
  })

  const waiting = projectStructuredAgentSessionStatusState(
    [clear, commandMessage(commandId, 2, 500)],
    [pendingSubmission('c1', 500, 2)]
  )
  expect(waiting.latestRequest).toBeNull()
  expect(waiting.summary).toMatchObject({
    status: 'working',
    commandOnly: true,
    statusStartedAt: 500
  })
})
