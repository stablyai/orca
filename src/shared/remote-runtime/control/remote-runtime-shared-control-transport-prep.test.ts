// A control socket reached through an SSH tunnel reopens the tunnel before each dial; a tunnel that
// cannot open yet fails that dial, so the reconnect schedule keeps trying until the host is back.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RemoteRuntimeSharedControlConnection } from './remote-runtime-shared-control-connection'
import { remoteRuntimeUnavailableError } from '../requests/remote-runtime-request-frames'
import {
  clearRemoteRuntimeOneLink,
  remoteRuntimeOneLinkFor,
  setRemoteRuntimeOneLink
} from './remote-runtime-one-link'
import { requestSharedControl } from '../requests/remote-runtime-shared-control-requests'
import { rejectSharedControlPendingRequest } from './remote-runtime-shared-control-state'
import type { SharedControlPendingRequest } from './remote-runtime-shared-control-types'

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

  it('keeps redialling when the request that opened it times out while preparing', async () => {
    vi.useFakeTimers()
    const tunnel = Promise.withResolvers<void>()
    let dials = 0
    const connection = new RemoteRuntimeSharedControlConnection(pairing, {
      prepareTransport: () => tunnel.promise,
      openChannel: () => () => {
        dials += 1
        return { ok: false, error: remoteRuntimeUnavailableError('refused') }
      }
    })
    try {
      const timedOut = expect(connection.request('status.get', undefined, 1_000)).rejects.toThrow()
      await vi.advanceTimersByTimeAsync(1_000)
      await timedOut
      tunnel.resolve()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(dials).toBeGreaterThan(1)
    } finally {
      connection.close()
    }
  })

  it('routes calls made while preparing off the host link that waits on them', async () => {
    vi.useFakeTimers()
    const during: string[] = []
    const after: string[] = []
    const route = (into: string[]) => () =>
      void into.push(remoteRuntimeOneLinkFor(pairing) ? 'link' : 'own socket')
    const connection = new RemoteRuntimeSharedControlConnection(pairing, {
      binaryChannels: false,
      prepareTransport: async () => {
        route(during)()
        setTimeout(route(after), 100)
      },
      openChannel: () => () => ({ ok: false, error: remoteRuntimeUnavailableError('refused') })
    })
    setRemoteRuntimeOneLink('env-1', pairing, () => connection)
    try {
      connection.reconnectNow()
      await vi.advanceTimersByTimeAsync(1_000)
      expect([during[0], after[0]]).toEqual(['own socket', 'link'])
    } finally {
      clearRemoteRuntimeOneLink('env-1')
      connection.close()
    }
  })

  it('marks an unavailable request as unsent when readiness fails before dispatch', async () => {
    const pendingRequests = new Map<string, SharedControlPendingRequest<unknown>>()

    const result = requestSharedControl({
      pendingRequests,
      deviceToken: 't',
      method: 'worktree.create',
      params: {},
      timeoutMs: 1_000,
      ensureReady: () => Promise.reject(remoteRuntimeUnavailableError('host offline')),
      send: () => false
    })

    await expect(result).rejects.toMatchObject({
      code: 'remote_runtime_unavailable',
      data: { requestSent: false }
    })
  })

  it('does not mark an unavailable request as unsent after dispatch', async () => {
    const pendingRequests = new Map<string, SharedControlPendingRequest<unknown>>()
    let requestId = ''
    const result = requestSharedControl({
      pendingRequests,
      deviceToken: 't',
      method: 'worktree.create',
      params: {},
      timeoutMs: 1_000,
      ensureReady: () => Promise.resolve(),
      send: (id) => {
        requestId = id
        return true
      }
    })
    await vi.waitFor(() => expect(requestId).not.toBe(''))
    rejectSharedControlPendingRequest(
      pendingRequests,
      requestId,
      remoteRuntimeUnavailableError('reply lost')
    )

    const error = await result.catch((value: unknown) => value)
    expect(error).toMatchObject({ code: 'remote_runtime_unavailable' })
    expect(error).not.toHaveProperty('data.requestSent')
  })
})
