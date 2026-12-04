import { describe, expect, it, vi } from 'vitest'
import type { AgentSessionSubscribeEvent } from '../../agent-session-wire'
import { startStructuredAgentSessionLiveRead } from './structured-agent-session-live-read'

function batch(sequence: number, items: unknown[] = []): AgentSessionSubscribeEvent {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double; supplies only the fields this path reads
  return {
    type: 'batch',
    sessionId: 's',
    batch: { cursor: { epoch: 'e', sequence }, items, removedItemIds: [], submissions: [] }
  } as AgentSessionSubscribeEvent
}

async function settle(): Promise<void> {
  for (let index = 0; index < 10; index++) {
    await Promise.resolve()
  }
}

describe('live read credit hooks', () => {
  it('advances, seeds, observes before coalescing, and loses inside a failed append decode', async () => {
    vi.useFakeTimers()
    try {
      const calls: string[] = []
      const streams: ((event: AgentSessionSubscribeEvent, runtimeId?: string) => void)[] = []
      const read = startStructuredAgentSessionLiveRead({
        applyEvent: (event) => calls.push(`apply:${event.type}`),
        applyError: () => {},
        getCursor: () => ({ epoch: 'e', sequence: 3 }),
        onContactLost: () => calls.push('contact-lost'),
        onHistoryReadInvalidated: () => {},
        sessionId: 's',
        subscribe: async (_params, onEvent) => {
          streams.push(onEvent)
          return { unsubscribe: () => {} }
        },
        textAppend: Promise.resolve({ textAppend: 1 }),
        readCurrentRequests: async () => {
          throw new Error('unused')
        },
        subscribeRetryNow: () => () => {},
        credit: {
          openGenerationAdvanced: (generation) => calls.push(`advance:${generation}`),
          subscribeCursor: (generation, cursor) =>
            calls.push(`cursor:${generation}:${cursor?.sequence}`),
          observeFrame: (event, generation, runtimeId) =>
            calls.push(`observe:${generation}:${event.type}${runtimeId ? `@${runtimeId}` : ''}`)
        }
      })
      // The advance happens before the open's first await.
      expect(calls).toEqual(['advance:1'])
      await settle()
      expect(calls).toEqual(['advance:1', 'cursor:1:3'])
      streams[0]!(batch(3))
      expect(calls.slice(2)).toEqual(['observe:1:batch', 'apply:batch'])
      calls.length = 0
      // An ordinary frame is seen by the latch now, while the reducer waits for the coalescer.
      streams[0]!(batch(4))
      expect(calls).toEqual(['observe:1:batch'])
      calls.length = 0
      // The transport's authenticated runtime reaches the latch with the frame.
      streams[0]!(batch(5), 'runtime-a')
      expect(calls).toEqual(['observe:1:batch@runtime-a'])
      calls.length = 0
      // A malformed append replaces the connected stream: the next open advances synchronously,
      // inside this same delivery, before any later frame.
      streams[0]!(batch(6, [{ itemId: 'x', textAppend: 'not an append' }]))
      expect(calls).toContain('advance:2')
      expect(calls).not.toContain('observe:1:batch')
      read.dispose()
    } finally {
      vi.useRealTimers()
    }
  })
})

it('requests the last applied journal position when a delivery frame is missing', async () => {
  const streams: ((event: AgentSessionSubscribeEvent) => void)[] = []
  const resumes: number[] = []
  let sequence = 10
  const read = startStructuredAgentSessionLiveRead({
    applyEvent(event) {
      if (event.type === 'batch') {
        sequence = event.batch.cursor.sequence
      }
    },
    applyError: () => {},
    getCursor: () => ({ epoch: 'e', sequence }),
    onContactLost: () => {},
    onHistoryReadInvalidated: () => {},
    sessionId: 's',
    subscribe: async (params, onEvent) => {
      resumes.push(params.cursor?.sequence ?? 0)
      streams.push(onEvent)
      return { unsubscribe() {} }
    },
    readCurrentRequests: async () => {
      throw new Error('unused')
    },
    subscribeRetryNow: () => () => {}
  })
  try {
    await settle()
    function deliver(stream: number, frameSequence: number, cursor: number) {
      const event = batch(cursor)
      if (event.type === 'batch') {
        streams[stream]({ ...event, frameSequence })
      }
    }
    deliver(0, 1, 11)
    deliver(0, 3, 19)
    await settle()
    expect(resumes).toEqual([10, 11])
    expect(sequence).toBe(11)
    deliver(0, 2, 12)
    expect(sequence).toBe(11)
    deliver(1, 1, 19)
    expect(sequence).toBe(19)
  } finally {
    read.dispose()
  }
})
