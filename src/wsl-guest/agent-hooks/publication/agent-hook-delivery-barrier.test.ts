import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AGENT_HOOK_NOTIFICATION_METHOD,
  AGENT_HOOK_REQUEST_REPLAY_METHOD,
  type AgentHookRelayEnvelope
} from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import { RelayDispatcher } from '../../transport/publication/dispatcher'
import { MessageType, encodeFrame } from '../../transport/wire/protocol'
import { FrameDecoder } from '../../transport/wire/relay-frame-decoder'
import {
  publishAgentHookEnvelope,
  waitForPendingAgentHookDeliveries
} from './agent-hook-envelope-publication'

function makeEnvelope(
  paneKey: string,
  state: 'working' | 'done' = 'working'
): AgentHookRelayEnvelope {
  return {
    paneKey,
    source: 'claude',
    connectionId: null,
    payload: {
      state,
      prompt: '',
      toolName: 'Bash'
    },
    spooledAgeMs: 1_000
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function createBackpressuredHarness(): {
  dispatcher: RelayDispatcher
  delivered: Record<string, unknown>[]
  flushOne: () => boolean
  flushAll: () => void
  feedReplayRequest: (id: number) => void
} {
  const delivered: Record<string, unknown>[] = []
  const decoder = new FrameDecoder((frame) => {
    if (frame.type === MessageType.Regular) {
      const parsed: unknown = JSON.parse(frame.payload.toString('utf8'))
      if (isRecord(parsed)) {
        delivered.push(parsed)
      }
    }
  })
  const pendingWrites: { data: Buffer; onSettled: (r: { ok: true }) => void }[] = []
  let drainCallback: (() => void) | null = null
  let saturated = false
  let writableLen = 0
  let seq = 1

  const dispatcher = new RelayDispatcher(
    (data, onSettled) => {
      writableLen += data.length
      pendingWrites.push({ data, onSettled })
      saturated = true
      return false
    },
    {
      supportsWriteCallback: true,
      writableLength: () => writableLen,
      writableHighWaterMark: () => 16 * 1024,
      waitWriteDrain: (cb) => {
        drainCallback = cb
        return () => {
          if (drainCallback === cb) {
            drainCallback = null
          }
        }
      }
    }
  )

  const flushOne = (): boolean => {
    const next = pendingWrites.shift()
    if (!next) {
      return false
    }
    writableLen = Math.max(0, writableLen - next.data.length)
    decoder.feed(next.data)
    next.onSettled({ ok: true })
    if (pendingWrites.length === 0 && saturated) {
      saturated = false
      const cb = drainCallback
      drainCallback = null
      cb?.()
    }
    return true
  }

  const flushAll = (): void => {
    while (flushOne()) {
      // drain until idle
    }
  }

  const feedReplayRequest = (id: number): void => {
    const payload = Buffer.from(
      JSON.stringify({ jsonrpc: '2.0', id, method: AGENT_HOOK_REQUEST_REPLAY_METHOD, params: {} })
    )
    dispatcher.feed(encodeFrame(MessageType.Regular, seq++, 0, payload))
  }

  return { dispatcher, delivered, flushOne, flushAll, feedReplayRequest }
}

describe('agent-hook replay delivery barrier', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('orders ordinary-lane replay notifications before the control-lane replay response under backpressure', async () => {
    const { dispatcher, delivered, flushAll, feedReplayRequest } = createBackpressuredHarness()
    try {
      dispatcher.onRequest(AGENT_HOOK_REQUEST_REPLAY_METHOD, async (_params, context) => {
        publishAgentHookEnvelope(dispatcher, makeEnvelope('pane-1'))
        publishAgentHookEnvelope(dispatcher, makeEnvelope('pane-2'))
        await waitForPendingAgentHookDeliveries(dispatcher, context.clientId, context.signal)
        return { replayed: 2 }
      })

      feedReplayRequest(1)
      await Promise.resolve()
      flushAll()
      await Promise.resolve()
      await Promise.resolve()
      flushAll()

      expect(delivered).toHaveLength(3)
      expect(delivered[0]).toMatchObject({
        method: AGENT_HOOK_NOTIFICATION_METHOD,
        params: { paneKey: 'pane-1' }
      })
      expect(delivered[1]).toMatchObject({
        method: AGENT_HOOK_NOTIFICATION_METHOD,
        params: { paneKey: 'pane-2' }
      })
      expect(delivered[2]).toMatchObject({ id: 1, result: { replayed: 2 } })
    } finally {
      dispatcher.dispose()
    }
  })

  it('waits for envelopes deferred to publication retry before sending the replay response', async () => {
    vi.useFakeTimers()
    const { dispatcher, delivered, flushAll, feedReplayRequest } = createBackpressuredHarness()
    try {
      const [clientId] = dispatcher.activeClientIds()
      // Fill the producer queue while the sink is saturated so the replay envelope enters redelivery.
      const filler = 'x'.repeat(8 * 1024)
      let filled = 0
      while (dispatcher.publishProducerNotification(clientId, 'filler.notif', { filler })) {
        filled += 1
      }
      expect(filled).toBeGreaterThan(0)

      dispatcher.onRequest(AGENT_HOOK_REQUEST_REPLAY_METHOD, async (_params, context) => {
        publishAgentHookEnvelope(dispatcher, makeEnvelope('pane-retry'))
        await waitForPendingAgentHookDeliveries(dispatcher, context.clientId, context.signal)
        return { replayed: 1 }
      })

      feedReplayRequest(2)
      await Promise.resolve()
      flushAll()
      await Promise.resolve()

      // Replay response must not have been written while the envelope is still awaiting retry.
      expect(delivered.some((m) => m.id === 2)).toBe(false)

      await vi.advanceTimersByTimeAsync(250)
      flushAll()
      await Promise.resolve()
      await Promise.resolve()
      flushAll()

      const hookIndex = delivered.findIndex(
        (m) =>
          m.method === AGENT_HOOK_NOTIFICATION_METHOD &&
          isRecord(m.params) &&
          m.params.paneKey === 'pane-retry'
      )
      const responseIndex = delivered.findIndex((m) => m.id === 2)
      expect(hookIndex).toBeGreaterThanOrEqual(0)
      expect(responseIndex).toBeGreaterThan(hookIndex)
    } finally {
      dispatcher.dispose()
    }
  })
})
