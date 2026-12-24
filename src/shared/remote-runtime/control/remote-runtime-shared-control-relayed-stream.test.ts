// A relayed stream (one naming a paired machine's own host) rides a binary channel or not at all:
// a channel stream ends with its socket, so a reconnect never resends it past the relay check.
import { describe, expect, it, vi } from 'vitest'
import { RemoteRuntimeSharedControlConnection } from './remote-runtime-shared-control-connection'
import { handleSharedControlSubscriptionResponse } from './remote-runtime-shared-control-state'
import { replaySharedControlSubscriptions } from '../requests/remote-runtime-shared-control-subscriptions'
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
