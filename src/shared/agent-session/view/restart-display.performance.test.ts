import { expect, it, vi } from 'vitest'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../journal/agent-session-journal-types'
import { agentJournalSubmissionKey } from '../journal/agent-session-journal-item-key'
import { agentSessionFailureWords } from '../failures/agent-session-failure-words'
import * as startFailureRowKey from '../failures/structured-agent-session-start-failure-row-key'
import { projectStructuredItemsToNativeChat } from './structured-agent-session-projection'
import { createStructuredAgentSessionMessageProjection } from './structured-agent-session-message-stream'
import { projectStructuredAgentSessionMessageRows } from './structured-agent-session-message-projection'
import {
  latestNativeChatOrcaStopCut,
  latestNativeChatTurnSinceRequest
} from '../../native-chat/transcript/continuation/native-chat-orca-stop-cut'
import { withJoinedRestartRows } from '../../native-chat/transcript/continuation/native-chat-joined-restart-rows'
import { latestRejectedSendRetry } from '../../native-chat/transcript/continuation/native-chat-rejected-send-retry'
import {
  noteStreamedTextRevision,
  rowsBesideStreamedText
} from './structured-agent-session-streamed-text-rows'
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
  const mk = (i: number, over?: Partial<AgentJournalSubmission>): AgentJournalSubmission =>
    Object.assign(
      {
        clientMessageId: `c-${i}`,
        fence: 1,
        payloadFingerprint: `fp-${i}`,
        dispatchState: 'accepted' as const,
        providerItemId: null,
        reason: null,
        submittedAt: i,
        resolvedAt: i,
        origin: 'client' as const,
        answeredInTurn: null
      },
      over
    )
  const [cut, turn] = [latestNativeChatOrcaStopCut, latestNativeChatTurnSinceRequest]
  for (const size of [300, 3000]) {
    const subs = Array.from({ length: size }, (_, i) => mk(i))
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
      const get: ProxyHandler<AgentJournalSubmission[]>['get'] = (t, p, r) => (
        typeof p === 'string' && /^\d+$/.test(p) && (n += 1),
        Reflect.get(t, p, r)
      )
      fn(new Proxy(subs, { get }))
      return n
    }
    expect(reads((p) => cut(items, p)) - reads((p) => turn(items, p))).toBe(0)
    const spy = vi.spyOn(startFailureRowKey, 'structuredAgentSessionStartFailureRowIdentity')
    try {
      const rej = [mk(0, { dispatchState: 'rejected', reason: 'err' }), ...subs.slice(1)]
      projectStructuredAgentSessionMessageRows(items, [], rej, projectStructuredItemsToNativeChat)
      expect(spy).toHaveBeenCalledTimes(0)
    } finally {
      spy.mockRestore()
    }
  }
  const row = (id: string, role: NativeChatMessage['role'], text: string, turnItemId?: string) => {
    const orcaStop = turnItemId ? { cause: 'quit' as const, turnItemId } : undefined
    return {
      id,
      role,
      blocks: [{ type: 'text' as const, text, ...(orcaStop && { orcaStop }) }],
      timestamp: 1,
      source: 'transcript' as const
    }
  }
  const note = 'Orca asked this agent to continue after a restart. Your own prompt was not re-sent.'
  const pairs = Array.from({ length: 50 }, (_, i) => [
    row(`s-${i}`, 'system', 'stop', `t-${i}`),
    row(`n-${i}`, 'system', note)
  ]).flat()
  const msgs = [...pairs, row('tail', 'assistant', 'a')]
  const turnKeys = msgs.map(() => undefined)
  const j1 = withJoinedRestartRows({ messages: msgs, turnKeys })
  const msgs2 = msgs.with(-1, { ...msgs.at(-1)!, blocks: [{ type: 'text', text: 'ab' }] })
  noteRevisedInPlace(msgs2, msgs, [msgs2.length - 1])
  const j2 = withJoinedRestartRows({ messages: msgs2, turnKeys })
  expect([j1.messages.length, j2.messages[0] === j1.messages[0]]).toEqual([51, true])
  expect(j2.messages[50]?.blocks[0]).toMatchObject({ text: 'ab' })
})

// Both chats ask on every structural change, so a Retry check that walked history would cost each tool call.
it('checks for Retry without reading history, streamed text or other failures at N=300 and N=3000', () => {
  const failure = { kind: 'providerStartFailed' as const, neverReachedAgent: true as const }
  const send = (id: string, over?: Partial<AgentJournalSubmission>): AgentJournalSubmission => ({
    clientMessageId: id,
    fence: 1,
    payloadFingerprint: `fp-${id}`,
    dispatchState: 'rejected',
    providerItemId: null,
    reason: null,
    rejection: failure,
    submittedAt: 1,
    resolvedAt: 2,
    origin: 'client',
    answeredInTurn: null,
    ...over
  })
  const row = (
    itemId: string,
    sequence: number,
    body: AgentJournalRenderItem['body']
  ): AgentJournalRenderItem => ({
    itemId,
    sequence,
    observedAt: sequence,
    revision: 1,
    turnScope: { kind: 'thread' },
    body
  })
  const text = (value: string) => [{ type: 'text' as const, text: value }]
  const asked = (id: string, at: number, over = {}) =>
    row(agentJournalSubmissionKey(id), at, {
      kind: 'message',
      role: 'user',
      blocks: text(id),
      ...over
    })
  const failed = (key: string, at: number) =>
    row(`orca:start-failure%3A${key}`, at, {
      kind: 'status',
      ...agentSessionFailureWords(failure, { surface: 'row' }),
      tone: 'error',
      failure
    })
  for (const size of [300, 3000]) {
    const history = Array.from({ length: size }, (_, i) =>
      row(`r-${i}`, i + 1, { kind: 'message', role: 'assistant', blocks: text(`${i}`) })
    )
    const check = (tail: AgentJournalRenderItem[], sends: AgentJournalSubmission[]) => {
      let reads = 0
      const items = new Proxy([...history, ...tail], {
        get: (target, key, receiver) => {
          reads += typeof key === 'string' && /^\d+$/.test(key) ? 1 : 0
          return Reflect.get(target, key, receiver)
        }
      })
      return { offered: latestRejectedSendRetry(items, sends)?.clientMessageId, reads }
    }
    const [a, b] = [size + 1, size + 2]
    // An answered newest send, and a failed one a later send stands behind, read no row at all.
    const taken = send('b', { dispatchState: 'accepted' })
    expect(check([asked('a', a), failed('a', b)], [send('a'), taken])).toEqual({ reads: 0 })
    // The row a replacement's failed start saves stands before its message, others after it.
    expect(check([failed('a', a), asked('a', b)], [send('a')])).toEqual({ offered: 'a', reads: 2 })
    expect(check([asked('a', a), failed('g1', b)], [send('a')])).toEqual({ offered: 'a', reads: 2 })
    // Another message's row, two rows, a later turn, a command, mail and a kept card offer nothing.
    const turn = row('t', size + 3, { kind: 'turn', turnId: 't', state: 'completed' })
    const own = [asked('a', a), failed('g1', b)]
    for (const [tail, sends] of [
      [
        [asked('a', a), failed('z', b)],
        [send('z'), send('a')]
      ],
      [[...own, failed('g2', size + 3)], [send('a')]],
      [[...own, turn], [send('a')]],
      [[asked('a', a, { command: { name: 'compact' } }), failed('g1', b)], [send('a')]],
      [[asked('a', a, { origin: 'connector' }), failed('g1', b)], [send('a')]],
      [own, [send('a', { keptAsQueuedMessageId: 'a' })]],
      [own, [send('a', { queuedMessageId: 'q' })]],
      [own, [send('a', { origin: 'host' })]],
      [own, [send('a', { dispatchState: 'unknown' })]],
      [own, [send('a', { rejection: { kind: 'providerStartFailed' }, handedOverAt: 1 })]]
    ] satisfies [AgentJournalRenderItem[], AgentJournalSubmission[]][]) {
      const { offered, reads } = check(tail, sends)
      expect(offered).toBeUndefined()
      expect(reads).toBeLessThanOrEqual(3)
    }

    // A streamed token keeps the rows both chats memo this check on, so it does not run again.
    const reply = row('live', a, { kind: 'message', role: 'assistant', blocks: text('Re') })
    const before = [...history, reply]
    const grown = { ...reply, revision: 2, body: { ...reply.body, blocks: text('Reply') } }
    const after = [...history, grown]
    noteRevisedInPlace(after, before, [size])
    noteStreamedTextRevision(after, before)
    expect(rowsBesideStreamedText(after)).toBe(rowsBesideStreamedText(before))
  }
})
