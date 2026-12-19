// A relayed stream (one naming a paired machine's own host) rides a binary channel or not at all:
// a channel stream ends with its socket, so a reconnect never resends it past the relay check.
import { describe, expect, it, vi } from 'vitest'
import { RemoteRuntimeSharedControlConnection } from './remote-runtime-shared-control-connection'
import { getCleanupRequest } from './remote-runtime-shared-control-protocol'
import { closeSharedControlSocket } from './remote-runtime-shared-control-socket-close'
import { handleSharedControlSubscriptionResponse } from './remote-runtime-shared-control-state'
import {
  closeSharedControlLogicalSubscription,
  replaySharedControlSubscriptions
} from '../requests/remote-runtime-shared-control-subscriptions'
import type { SharedControlLogicalSubscription } from './remote-runtime-shared-control-types'

const pairing = {
  endpoint: 'ws://127.0.0.1:9',
  hostPublicKeyB64: 'k',
  credential: { kind: 'token' as const, deviceToken: 't' }
}
const callbacks = { onResponse: () => {}, onError: () => {} }

describe('relayed shared-control streams', () => {
  it('refuses a relayed stream on a connection without binary channels, before any socket', async () => {
    const connection = new RemoteRuntimeSharedControlConnection(pairing, { binaryChannels: false })
    try {
      await expect(
        connection.subscribe('terminal.multiplex', {}, 1_000, callbacks, undefined, {
          binaryChannel: true,
          executionHost: 'runtime:wsl-ubuntu'
        })
      ).rejects.toMatchObject({ code: 'remote_runtime_unavailable' })
      expect(connection.getDiagnostics().state).not.toBe('ready')
    } finally {
      connection.close()
    }
  })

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

  it('notifies onClose when a binary-channel stream ends with an ok:false response', () => {
    const onResponse = vi.fn()
    const onClose = vi.fn()
    const stream: SharedControlLogicalSubscription<unknown> = {
      requestId: 'relayed-refused',
      method: 'runtime.clientEvents.subscribe',
      params: {},
      retainedParamsBytes: 0,
      callbacks: { onResponse, onError: () => {}, onClose },
      sent: true,
      closed: false,
      closeAfterReady: false,
      remoteSubscriptionId: null,
      binaryChannel: 7,
      executionHost: 'runtime:wsl-ubuntu'
    }
    const subscriptions = new Map([[stream.requestId, stream]])
    handleSharedControlSubscriptionResponse(subscriptions, stream, {
      id: stream.requestId,
      ok: false,
      error: { code: 'remote_runtime_unavailable', message: 'WSL host stopped' }
    })
    expect(onResponse).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(stream.closed).toBe(true)
    expect(subscriptions.size).toBe(0)
  })

  it('builds frame-scoped unsubscribe requests for shared-control agentSession and workerDock streams', () => {
    const transcript: SharedControlLogicalSubscription<unknown> = {
      requestId: 'req-transcript-1',
      method: 'agentSession.subscribe',
      params: { sessionId: 'sess-1' },
      retainedParamsBytes: 0,
      callbacks,
      sent: true,
      closed: false,
      closeAfterReady: false,
      remoteSubscriptionId: null
    }
    const dock: SharedControlLogicalSubscription<unknown> = {
      requestId: 'req-dock-1',
      method: 'orchestration.workerDockSubscribe',
      params: { party: 'session:sess-1' },
      retainedParamsBytes: 0,
      callbacks,
      sent: true,
      closed: false,
      closeAfterReady: false,
      remoteSubscriptionId: null
    }
    expect(getCleanupRequest(transcript)).toEqual({
      method: 'agentSession.unsubscribe',
      params: { sessionId: 'sess-1', subscriptionId: 'req-transcript-1' }
    })
    expect(getCleanupRequest(dock)).toEqual({
      method: 'orchestration.workerApprovalsUnsubscribe',
      params: { subscriptionId: 'req-dock-1' }
    })
  })

  it.each([
    {
      method: 'agentSession.subscribe',
      params: { sessionId: 'sess-2', cursor: { epoch: 'e1', sequence: 10 } }
    },
    {
      method: 'orchestration.workerDockSubscribe',
      params: { party: 'session:sess-2' }
    }
  ])(
    'ends sent $method streams on socket close or ok:false and never replays or sends unsubscribe before sent',
    ({ method, params }) => {
      // Unsent stream must not be replayed on reconnect and closing it must not emit a ghost unsubscribe.
      const unsent: SharedControlLogicalSubscription<unknown> = {
        requestId: `req-unsent-${method}`,
        method,
        params,
        retainedParamsBytes: 0,
        callbacks,
        sent: false,
        closed: false,
        closeAfterReady: false,
        remoteSubscriptionId: null
      }
      const unsentMap = new Map([[unsent.requestId, unsent]])
      const replayed: string[] = []
      replaySharedControlSubscriptions({
        subscriptions: unsentMap,
        send: (subscription) => replayed.push(subscription.requestId),
        tagReplayedResponses: true
      })
      expect(replayed).toEqual([])
      expect(unsent.pendingReplayTag).toBeUndefined()

      const cleanupRequests: unknown[] = []
      closeSharedControlLogicalSubscription({
        subscriptions: unsentMap,
        subscription: unsent,
        request: (reqMethod, reqParams) => cleanupRequests.push({ reqMethod, reqParams })
      })
      expect(cleanupRequests).toEqual([])
      expect(unsent.closed).toBe(true)
      expect(unsentMap.size).toBe(0)

      // Sent stream ends cleanly on socket close and notifies onClose once.
      const onClose = vi.fn()
      const onResponse = vi.fn()
      const stream: SharedControlLogicalSubscription<unknown> = {
        requestId: `req-sent-${method}`,
        method,
        params,
        retainedParamsBytes: 0,
        callbacks: { onResponse, onError: () => {}, onClose },
        sent: true,
        closed: false,
        closeAfterReady: false,
        remoteSubscriptionId: null
      }
      const subscriptions = new Map([[stream.requestId, stream]])
      const notifyEnded = closeSharedControlSocket({
        reportClose: () => {},
        state: 'ready',
        channel: null,
        pendingRequests: new Map(),
        subscriptions,
        readyWaiters: [],
        lastClose: null,
        clearReadinessTimer: () => {}
      })
      expect(subscriptions.size).toBe(0)
      expect(stream.closed).toBe(true)
      notifyEnded()
      expect(onClose).toHaveBeenCalledTimes(1)

      // Sent stream ends cleanly on ok:false and notifies onClose once.
      const onErrorClose = vi.fn()
      const refusedStream: SharedControlLogicalSubscription<unknown> = {
        requestId: `req-refused-${method}`,
        method,
        params,
        retainedParamsBytes: 0,
        callbacks: { onResponse, onError: () => {}, onClose: onErrorClose },
        sent: true,
        closed: false,
        closeAfterReady: false,
        remoteSubscriptionId: null
      }
      const refusedMap = new Map([[refusedStream.requestId, refusedStream]])
      handleSharedControlSubscriptionResponse(refusedMap, refusedStream, {
        id: refusedStream.requestId,
        ok: false,
        error: { code: 'not_found', message: 'Session unavailable' }
      })
      expect(refusedStream.closed).toBe(true)
      expect(refusedMap.size).toBe(0)
      expect(onErrorClose).toHaveBeenCalledTimes(1)
    }
  )
})
