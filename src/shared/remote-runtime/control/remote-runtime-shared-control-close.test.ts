import { afterEach, describe, expect, it, vi } from 'vitest'
import { pairedRuntimeConnectionFromOffer } from '../pairing/paired-runtime-connection'
import { RemoteRuntimeClientError } from '../remote-runtime-client-error'
import { RemoteRuntimeSharedControlConnection } from './remote-runtime-shared-control-connection'
import {
  closeSharedControlTestServers,
  createSharedControlTestServer
} from './remote-runtime-shared-control-test-server'

afterEach(async () => {
  vi.restoreAllMocks()
  await closeSharedControlTestServers()
})

describe('closing a shared control connection', () => {
  it('closes every subscription and the socket even when one subscription close throws', async () => {
    const server = await createSharedControlTestServer()
    const connection = new RemoteRuntimeSharedControlConnection(
      pairedRuntimeConnectionFromOffer(server.offer)
    )
    expect((await connection.request('status.get', undefined, 1_000)).ok).toBe(true)
    const subscriptions = (connection as unknown as { subscriptions: Map<string, unknown> })
      .subscriptions
    subscriptions.set('first', { requestId: 'first' })
    subscriptions.set('second', { requestId: 'second' })
    const closed: string[] = []
    vi.spyOn(
      RemoteRuntimeSharedControlConnection.prototype as unknown as {
        closeSubscription: (requestId: string) => void
      },
      'closeSubscription'
    ).mockImplementation((requestId) => {
      closed.push(requestId)
      if (requestId === 'first') {
        throw new Error('cleanup send failed')
      }
    })

    expect(() => connection.close()).toThrow('cleanup send failed')

    expect(closed).toEqual(['first', 'second'])
    expect(connection.isReady()).toBe(false)
    expect(connection.getDiagnostics().state).toBe('closed')
  })

  it('does not redial once dial admission refuses', async () => {
    const server = await createSharedControlTestServer()
    let admitted = 0
    let refused = 0
    const connection = new RemoteRuntimeSharedControlConnection(
      pairedRuntimeConnectionFromOffer(server.offer),
      {
        // The first dial is admitted; every later one is refused, as for a removed server.
        prepareDialAdmission: async () => {
          if (admitted === 0) {
            admitted += 1
            return null
          }
          refused += 1
          return new RemoteRuntimeClientError('runtime_environment_removed', 'gone')
        }
      }
    )
    expect((await connection.request('status.get', undefined, 1_000)).ok).toBe(true)

    server.closeClients()
    await vi.waitFor(() => expect(refused).toBeGreaterThan(0), { timeout: 5_000 })
    await new Promise((resolve) => setTimeout(resolve, 1_500))

    expect(server.connectionCount()).toBe(1)
    connection.close()
  })
})
