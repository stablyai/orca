import { createServer, connect, type LookupFunction, type Socket } from 'node:net'
import type * as Net from 'node:net'
import { afterEach, expect, it, vi } from 'vitest'
import { connectBrowserNetworkDirectTarget } from './browser-network-direct-connect'

vi.mock('node:net', async (importOriginal) => {
  const actual = await importOriginal<typeof Net>()
  return { ...actual, connect: vi.fn(actual.connect) }
})

const cleanups: (() => void | Promise<void>)[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  vi.mocked(connect).mockClear()
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

it('dials a direct browser tunnel target with a longer per-address TCP attempt window', async () => {
  const sockets = new Set<Socket>()
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.end()
  })
  const port = await new Promise<number>((resolve) =>
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      resolve(typeof address === 'object' && address ? address.port : 0)
    })
  )
  cleanups.push(
    () =>
      new Promise<void>((done) => {
        sockets.forEach((socket) => socket.destroy())
        server.close(() => done())
      })
  )

  const lookup: LookupFunction = (_hostname, options, callback) => {
    if (options.all) {
      callback(null, [{ address: '127.0.0.1', family: 4 }])
      return
    }
    callback(null, '127.0.0.1', 4)
  }
  const socket = connectBrowserNetworkDirectTarget({ host: 'localhost', port }, lookup)
  cleanups.push(() => {
    socket.destroy()
  })
  await new Promise<void>((resolve, reject) => {
    socket.once('connect', resolve)
    socket.once('error', reject)
  })

  expect(vi.mocked(connect)).toHaveBeenCalledTimes(1)
  expect(vi.mocked(connect).mock.calls[0]![0]).toMatchObject({
    host: 'localhost',
    port,
    allowHalfOpen: true,
    autoSelectFamilyAttemptTimeout: 1000,
    lookup
  })
})
