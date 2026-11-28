import type { AddressInfo } from 'node:net'
import { WebSocketServer, type WebSocket } from 'ws'
import {
  decrypt,
  deriveSharedKey,
  encrypt,
  generateKeyPair,
  publicKeyFromBase64,
  publicKeyToBase64
} from '../e2ee/node/e2ee-crypto'
import { encodePairingOffer, parsePairingCode } from '../pairing/pairing'
import type { PairingOffer } from '../pairing/mobile-relay-pairing-offer'

/** A paired Orca server on loopback that authenticates any device and answers every request. */
export type SharedControlTestServer = {
  offer: PairingOffer
  /** Sockets that completed the e2ee hello, i.e. dials that reached this server. */
  connectionCount: () => number
  closeClients: () => void
}

const servers: WebSocketServer[] = []

export async function closeSharedControlTestServers(): Promise<void> {
  await Promise.all(
    servers.splice(0).map(
      (server) =>
        new Promise<void>((resolve) => {
          for (const client of server.clients) {
            client.close()
          }
          server.close(() => resolve())
        })
    )
  )
}

export async function createSharedControlTestServer(): Promise<SharedControlTestServer> {
  const keyPair = generateKeyPair()
  let connectionCount = 0
  // Bound to the address clients dial, so no other loopback listener can answer in its place.
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  servers.push(wss)
  wss.on('connection', (ws) => {
    let sharedKey: Uint8Array | null = null
    let authenticated = false
    ws.on('message', (data, isBinary) => {
      if (isBinary) {
        return
      }
      const frame = data.toString()
      if (!sharedKey) {
        const hello: { publicKeyB64?: string } = JSON.parse(frame)
        if (!hello.publicKeyB64) {
          ws.close(4001, 'Invalid e2ee_hello')
          return
        }
        connectionCount += 1
        sharedKey = deriveSharedKey(keyPair.secretKey, publicKeyFromBase64(hello.publicKeyB64))
        ws.send(JSON.stringify({ type: 'e2ee_ready' }))
        return
      }
      const plaintext = decrypt(frame, sharedKey)
      if (!plaintext) {
        return
      }
      if (!authenticated) {
        authenticated = true
        send(ws, sharedKey, { type: 'e2ee_authenticated' })
        return
      }
      const request: { id: string; method: string } = JSON.parse(plaintext)
      send(ws, sharedKey, {
        id: request.id,
        ok: true,
        result: { method: request.method },
        _meta: { runtimeId: 'runtime-test' }
      })
    })
  })
  await new Promise<void>((resolve) => wss.once('listening', resolve))
  const { port } = wss.address() as AddressInfo
  const offer = parsePairingCode(
    encodePairingOffer({
      v: 2,
      endpoint: `ws://127.0.0.1:${port}`,
      deviceToken: 'device-token',
      publicKeyB64: publicKeyToBase64(keyPair.publicKey)
    })
  )
  if (!offer) {
    throw new Error('Failed to create test pairing')
  }
  return {
    offer,
    connectionCount: () => connectionCount,
    closeClients: () => wss.clients.forEach((client) => client.close(4001, 'test close'))
  }
}

function send(ws: WebSocket, sharedKey: Uint8Array, message: unknown): void {
  ws.send(encrypt(JSON.stringify(message), sharedKey))
}
