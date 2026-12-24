import { createServer, type Socket } from 'node:net'
import type { AddressInfo } from 'node:net'
import type { Duplex } from 'node:stream'
import { once } from 'node:events'
import { afterEach, describe, expect, it } from 'vitest'
import { RoutedWebSocketAgent } from './routed-websocket-agent'

const sockets = new Set<Socket>()
const servers = new Set<ReturnType<typeof createServer>>()

async function listen(handler: (socket: Socket) => void): Promise<number> {
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    handler(socket)
  })
  servers.add(server)
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return (server.address() as AddressInfo).port
}

afterEach(async () => {
  for (const socket of sockets) {
    socket.destroy()
  }
  await Promise.all(
    [...servers].map((server) => new Promise<void>((resolve) => server.close(() => resolve())))
  )
  servers.clear()
})

function dial(proxy: URL, target: URL, signal?: AbortSignal): Promise<Duplex> {
  const agent = new RoutedWebSocketAgent({
    secure: target.protocol === 'wss:',
    resolveProxy: async () => ({ proxy, directFallback: false })
  })
  return new Promise((resolve, reject) => {
    agent.createConnection(
      { host: target.hostname, port: target.port, proxyConnectSignal: signal },
      (err, stream) => {
        if (err) {
          agent.destroy()
          reject(err)
        } else {
          stream.once('close', () => agent.destroy())
          resolve(stream)
        }
      }
    )
  })
}

describe('SOCKS5 paired proxy tunnel', () => {
  it('passes a remote hostname to a local SOCKS5 fixture and exchanges data', async () => {
    const remoteName = 'fixture.test'
    const expected = Buffer.concat([
      Buffer.from([5, 1, 0, 3, remoteName.length]),
      Buffer.from(remoteName),
      Buffer.from([0x1a, 0x70])
    ])
    let observed = Buffer.alloc(0)
    let stage: 'greeting' | 'request' | 'data' = 'greeting'
    const port = await listen((socket) => {
      let pending = Buffer.alloc(0)
      socket.on('data', (chunk) => {
        pending = Buffer.concat([pending, chunk])
        if (stage === 'greeting' && pending.length >= 2 + pending[1]) {
          pending = pending.subarray(2 + pending[1])
          stage = 'request'
          socket.write(Buffer.from([5, 0]))
        }
        if (stage === 'request' && pending.length >= expected.length) {
          observed = pending.subarray(0, expected.length)
          pending = pending.subarray(expected.length)
          stage = 'data'
          socket.write(Buffer.from([5, 0, 0, 1, 127, 0, 0, 1, 0, 0]))
        }
        if (stage === 'data' && pending.toString() === 'hello') {
          pending = Buffer.alloc(0)
          socket.write('world')
        }
      })
    })
    const stream = await dial(
      new URL(`socks5h://127.0.0.1:${port}`),
      new URL('ws://fixture.test:6768')
    )
    stream.write('hello')
    const [response] = await once(stream, 'data')
    expect(response.toString()).toBe('world')
    expect(observed).toEqual(expected)
    stream.destroy()
  })

  it('cancels a pending SOCKS handshake and closes its socket', async () => {
    let accept!: (socket: Socket) => void
    const accepted = new Promise<Socket>((resolve) => {
      accept = resolve
    })
    const port = await listen(accept)
    const controller = new AbortController()
    const connected = dial(
      new URL(`socks5://127.0.0.1:${port}`),
      new URL('ws://127.0.0.1:6768'),
      controller.signal
    )
    const socket = await accepted
    socket.resume()
    const closed = once(socket, 'close')
    const rejected = expect(connected).rejects.toThrow('SOCKS5 connection aborted')
    controller.abort()
    await rejected
    await closed
  })
})
