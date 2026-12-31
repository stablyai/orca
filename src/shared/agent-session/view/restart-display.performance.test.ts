import { expect, it, vi } from 'vitest'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../journal/agent-session-journal-item-key'
import * as startFailureRowKey from '../failures/structured-agent-session-start-failure-row-key'
import { projectStructuredItemsToNativeChat } from './structured-agent-session-projection'
import { createStructuredAgentSessionMessageProjection } from './structured-agent-session-message-stream'
import { projectStructuredAgentSessionMessageRows } from './structured-agent-session-message-projection'
import {
  latestNativeChatOrcaStopCut,
  latestNativeChatTurnSinceRequest
} from '../../native-chat/transcript/continuation/native-chat-orca-stop-cut'
import { withJoinedRestartRows } from '../../native-chat/transcript/continuation/native-chat-joined-restart-rows'
import type { NativeChatMessage } from '../../native-chat/native-chat-types'
import { noteRevisedInPlace } from './revised-in-place-lists'

// #70533 reverted restart display because each update revisited the history.
it('projects only the appended reply and its revisions after a restart', () => {
  for (const size of [300, 3000, 30000]) {
    let visited = 0
    const stream = createStructuredAgentSessionMessageProjection((items) => {
      visited += items.length
      return projectStructuredItemsToNativeChat(items)
    })
    const stable: never[] = []
    const message = (sequence: number): AgentJournalRenderItem => ({
      itemId: String(sequence),
      sequence,
      observedAt: sequence,
      revision: 1,
      body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Reply' }] }
    })
    const items = Array.from({ length: size }, (_, i) => message(i + 1))
    items[size - 1] = {
      ...message(size),
      body: {
        kind: 'message',
        role: 'user',
        origin: 'restart-continuation',
        blocks: [{ type: 'text', text: 'Resume' }]
      }
    }
    expect(stream(items, stable, stable).at(-1)?.restartContinuation).toBe(true)
    expect(visited).toBe(size)
    visited = 0
    const appended = [...items, message(size + 1)]
    stream(appended, stable, stable)
    expect(visited).toBe(1)
    visited = 0
    const edited = [...items, { ...message(size + 1), revision: 2 }]
    noteRevisedInPlace(edited, appended, [size])
    stream(edited, stable, stable)
    expect(visited).toBe(2)
  }
})

it('does 0 extra submission visits in Orca-stop cut, 0 unrelated start-key builds, and bounded revisedJoin at N=300 and N=3000', () => {
  const mkSub = (i: number, over?: Partial<AgentJournalSubmission>): AgentJournalSubmission => ({
    clientMessageId: `c-${i}`,
    fence: 1,
    payloadFingerprint: `fp-${i}`,
    dispatchState: 'accepted',
    providerItemId: null,
    reason: null,
    submittedAt: i,
    resolvedAt: i,
    origin: 'client',
    answeredInTurn: null,
    ...over
  })
  for (const size of [300, 3000]) {
    const subs = Array.from({ length: size }, (_, i) => mkSub(i))
    const items: AgentJournalRenderItem[] = subs.map((s, i) => ({
      itemId: agentJournalSubmissionKey(s.clientMessageId),
      sequence: i + 1,
      observedAt: i + 1,
      revision: 1,
      turnScope: { kind: 'thread' },
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: s.clientMessageId }] }
    }))
    const reads = (fn: (p: readonly AgentJournalSubmission[]) => void) => {
      let n = 0
      fn(
        new Proxy(subs, {
          get: (t, p, r) => (
            typeof p === 'string' && /^\d+$/.test(p) && (n += 1),
            Reflect.get(t, p, r)
          )
        })
      )
      return n
    }
    expect(
      reads((p) => latestNativeChatOrcaStopCut(items, p)) -
        reads((p) => latestNativeChatTurnSinceRequest(items, p))
    ).toBe(0)
    const keySpy = vi.spyOn(startFailureRowKey, 'structuredAgentSessionStartFailureRowIdentity')
    try {
      projectStructuredAgentSessionMessageRows(
        items,
        [],
        [mkSub(0, { dispatchState: 'rejected', reason: 'err' }), ...subs.slice(1)],
        projectStructuredItemsToNativeChat
      )
      expect(keySpy).toHaveBeenCalledTimes(0)
    } finally {
      keySpy.mockRestore()
    }
  }
  const row = (
    id: string,
    role: NativeChatMessage['role'],
    block: NativeChatMessage['blocks'][number]
  ): NativeChatMessage => ({ id, role, blocks: [block], timestamp: 1, source: 'transcript' })
  const note = 'Orca asked this agent to continue after a restart. Your own prompt was not re-sent.'
  const msgs = Array.from({ length: 50 }, (_, i) => [
    row(`s-${i}`, 'system', {
      type: 'text',
      text: 'stop',
      orcaStop: { cause: 'quit', turnItemId: `t-${i}` }
    }),
    row(`n-${i}`, 'system', { type: 'text', text: note })
  ])
    .flat()
    .concat(row('tail', 'assistant', { type: 'text', text: 'a' }))
  const turnKeys = msgs.map(() => undefined)
  const j1 = withJoinedRestartRows({ messages: msgs, turnKeys })
  const msgs2 = msgs.with(-1, { ...msgs.at(-1)!, blocks: [{ type: 'text', text: 'ab' }] })
  noteRevisedInPlace(msgs2, msgs, [msgs2.length - 1])
  const j2 = withJoinedRestartRows({ messages: msgs2, turnKeys })
  expect(j1.messages).toHaveLength(51)
  expect(j2.messages[0]).toBe(j1.messages[0])
  expect(j2.messages[50]?.blocks[0]).toMatchObject({ text: 'ab' })
})
