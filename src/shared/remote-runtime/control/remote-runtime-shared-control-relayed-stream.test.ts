// A relayed stream (one naming a paired machine's own host) rides a binary channel or not at all:
// a channel stream ends with its socket, so a reconnect never resends it past the relay check.
import { describe, expect, it, vi } from 'vitest'
import { handleSharedControlSubscriptionResponse } from './remote-runtime-shared-control-state'
import {
  closeSharedControlLogicalSubscription,
  createSharedControlSubscription,
  replaySharedControlSubscriptions
} from '../requests/remote-runtime-shared-control-subscriptions'
import type { SharedControlLogicalSubscription } from './remote-runtime-shared-control-types'
const callbacks = { onResponse: () => {}, onError: () => {} }

describe('relayed shared-control streams', () => {
  it('never replays a relayed channel stream on a reconnect', () => {
    const stream = {
      requestId: 'relayed',
      method: 'terminal.multiplex',
      params: {},
      retainedParamsBytes: 0,
      callbacks,
      sent: true,
      closed: false,
      closeAfterReady: false,
      remoteSubscriptionId: null,
      binaryChannel: 4,
      executionHost: 'runtime:wsl-ubuntu'
    } satisfies SharedControlLogicalSubscription<unknown>
    const resent: string[] = []
    replaySharedControlSubscriptions({
      subscriptions: new Map([[stream.requestId, stream]]),
      send: (subscription) => resent.push(subscription.requestId)
    })
    expect(resent).toEqual([])
  })

  it('releases the host voice subscription by its frame id on an open shared link', () => {
    const stream = createSharedControlSubscription({
      requestId: 'voice-frame',
      method: 'agentSession.codexVoice',
      params: { sessionId: 'chat', fence: 1, sdp: 'offer' },
      retainedParamsBytes: 32,
      callbacks
    })
    stream.sent = true
    const subscriptions = new Map([[stream.requestId, stream]])
    const requests: unknown[] = []
    closeSharedControlLogicalSubscription({
      subscriptions,
      subscription: stream,
      request: (method, params) => requests.push({ method, params })
    })
    expect(subscriptions.size).toBe(0)
    expect(requests).toEqual([
      {
        method: 'agentSession.unsubscribe',
        params: { sessionId: 'chat', subscriptionId: 'voice-frame' }
      }
    ])
  })

  it('closes a multiplex whose channel an older host shut for one terminal, so the rest reattach', () => {
    const onClose = vi.fn()
    const stream: SharedControlLogicalSubscription<unknown> = {
      requestId: 'multiplex',
      method: 'terminal.multiplex',
      params: {},
      retainedParamsBytes: 0,
      callbacks: { ...callbacks, onClose },
      sent: true,
      closed: false,
      closeAfterReady: false,
      remoteSubscriptionId: null,
      binaryChannel: 8,
      executionHost: 'runtime:wsl-ubuntu'
    }
    const subscriptions = new Map([[stream.requestId, stream]])
    handleSharedControlSubscriptionResponse(subscriptions, stream, {
      id: stream.requestId,
      ok: true,
      result: { type: 'end', streamId: 2, verdict: 'exited' },
      _meta: { runtimeId: 'wsl' }
    })
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(subscriptions.size).toBe(0)
  })
})
