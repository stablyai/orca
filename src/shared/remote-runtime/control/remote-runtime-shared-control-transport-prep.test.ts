// A control socket reached through an SSH tunnel reopens the tunnel before each dial; a tunnel that
// cannot open yet fails that dial, so the reconnect schedule keeps trying until the host is back.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RemoteRuntimeSharedControlConnection } from './remote-runtime-shared-control-connection'
import { remoteRuntimeUnavailableError } from '../requests/remote-runtime-request-frames'

const pairing = {
  endpoint: 'ws://127.0.0.1:9',
  hostPublicKeyB64: 'k',
  credential: { kind: 'token' as const, deviceToken: 't' }
}

describe('shared control transport preparation', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('reopens the transport before dialling and retries while it stays down', async () => {
    vi.useFakeTimers()
    const events: string[] = []
    let downFor = 2
    const connection = new RemoteRuntimeSharedControlConnection(pairing, {
      prepareTransport: async () => {
        if (downFor > 0) {
          downFor -= 1
          events.push('tunnel down')
          throw new Error('SSH host unreachable')
        }
        events.push('tunnel up')
      },
      openChannel: () => () => {
        events.push('dial')
        return { ok: false, error: remoteRuntimeUnavailableError('connection refused') }
      }
    })
    try {
      connection.reconnectNow()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(events.slice(0, 4)).toEqual(['tunnel down', 'tunnel down', 'tunnel up', 'dial'])
    } finally {
      connection.close()
    }
  })
})
