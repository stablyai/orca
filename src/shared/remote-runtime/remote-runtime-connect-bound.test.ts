import { WebSocket, WebSocketServer } from 'ws'
import { describe, expect, it } from 'vitest'
import { remoteRuntimeConnectOptions } from './remote-runtime-connect-bound'

describe('remote runtime connect options', () => {
  it('bounds the closing handshake so a silent host cannot hold the caller open', async () => {
    const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
    // A paused receiver never reads the client's close frame, so it never answers it.
    server.on('connection', (socket) => socket.pause())
    await new Promise<void>((resolve) => server.once('listening', resolve))
    const address = server.address()
    const port = typeof address === 'object' && address ? address.port : 0
    const client = new WebSocket(`ws://127.0.0.1:${port}`, remoteRuntimeConnectOptions())
    try {
      await new Promise<void>((resolve, reject) => {
        client.once('open', resolve)
        client.once('error', reject)
      })
      const startedAt = performance.now()
      const closed = new Promise<number>((resolve) =>
        client.once('close', () => resolve(performance.now() - startedAt))
      )
      client.close()
      // Well under ws's 30 s default, with room for a busy machine to fire the bound late.
      await expect(closed).resolves.toBeLessThan(10_000)
    } finally {
      for (const socket of server.clients) {
        socket.terminate()
      }
      await new Promise<void>((resolve) => server.close(() => resolve()))
    }
  })
})
