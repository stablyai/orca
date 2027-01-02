import { createServer, type Server } from 'node:http'
import { Socket } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WebSocketServer, type WebSocket } from 'ws'
import { listeningPort } from './connect-proxy.test-fixture'
import { createEnvProxiedWebSocket } from './env-proxy-websocket-agent'
import { RoutedWebSocketAgent } from './routed-websocket-agent'

// Regression: Node's 250 ms default made relay dials on slow links give up on a working IPv4 address.
const servers: Server[] = []

async function startServer(): Promise<number> {
  const server = createServer()
  servers.push(server)
  new WebSocketServer({ server })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return listeningPort(server)
}

/** The options every client dial handed to the kernel connect, whichever route opened it. */
async function dialOptions(open: () => WebSocket): Promise<unknown[]> {
  const connect = vi.spyOn(Socket.prototype, 'connect')
  const socket = open()
  // The plain server cannot finish a TLS handshake; an error still means the dial was made.
  await new Promise<void>((resolve) => {
    socket.once('open', () => resolve())
    socket.once('error', () => resolve())
  })
  socket.terminate()
  return connect.mock.calls.flat(2)
}

afterEach(() => {
  vi.restoreAllMocks()
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    server.close()
  }
})

describe('routed WebSocket dials give a slow address time to answer', () => {
  it.each(['ws', 'wss'])('on a direct %s: route', async (scheme) => {
    const port = await startServer()
    const agent = new RoutedWebSocketAgent({
      secure: scheme === 'wss',
      resolveProxy: async () => null
    })
    const options = await dialOptions(() =>
      createEnvProxiedWebSocket(`${scheme}://127.0.0.1:${port}`, { agent })
    )
    expect(options).toContainEqual(
      expect.objectContaining({ autoSelectFamilyAttemptTimeout: 1000 })
    )
  })
})
