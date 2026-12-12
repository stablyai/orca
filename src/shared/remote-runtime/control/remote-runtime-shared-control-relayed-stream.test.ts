// A relayed stream (one naming a paired machine's own host) rides a binary channel or not at all:
// a channel stream ends with its socket, so a reconnect never resends it past the relay check.
import { describe, expect, it } from 'vitest'
import { RemoteRuntimeSharedControlConnection } from './remote-runtime-shared-control-connection'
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
})
