// Named for the Node test runtime, as in Electron main: Bun's built-in ws exposes no network socket.
import { once } from 'node:events'
import type { IncomingMessage } from 'node:http'
import type { Socket } from 'node:net'
import { expect, it, vi } from 'vitest'
import { WebSocket, WebSocketServer } from 'ws'
import { startRemoteRuntimeRequestSocketLiveness } from './remote-runtime-request-socket-liveness'

it('counts only an arriving reply as progress, however pings and pongs split across packets', async () => {
  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(server, 'listening')
  const address = server.address()
  const accepted = once(server, 'connection') as Promise<[WebSocket, IncomingMessage]>
  const ws = new WebSocket(
    `ws://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`,
    { perMessageDeflate: false }
  )
  let network!: Socket
  ws.once('upgrade', (response) => (network = response.socket))
  await once(ws, 'open')
  const host = (await accepted)[1].socket
  const onReplyBytes = vi.fn()
  const stop = startRemoteRuntimeRequestSocketLiveness(ws, network, () => {}, onReplyBytes)
  const arrive = async (...bytes: number[]) => {
    const received = once(network, 'data')
    host.write(Buffer.from(bytes))
    await received
  }
  const filler = (length: number) => Array<number>(length).fill(1)
  try {
    // The largest pong, short of its last byte; then that byte with a whole ping and half a pong.
    await arrive(0x8a, 125, ...filler(124))
    await arrive(1, 0x89, 0, 0x8a)
    await arrive(0)
    // A finished small message, such as a keepalive.
    await arrive(0x82, 100, ...filler(100))
    expect(onReplyBytes).not.toHaveBeenCalled()

    await arrive(0x82, 126, 0x10, 0x00, ...filler(200))
    expect(onReplyBytes).toHaveBeenCalledTimes(1)
  } finally {
    stop()
    ws.terminate()
    server.close()
  }
})
