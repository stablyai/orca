import nacl from 'tweetnacl'
import { WebSocketServer } from 'ws'
import { afterEach, expect, it } from 'vitest'
import { createPairedE2EEClientHandshake } from '../e2ee/paired-e2ee-client-handshake'
import { NODE_PAIRED_E2EE_PRIMITIVES } from '../e2ee/node/paired-e2ee-node-primitives'
import { dialRemoteRuntimeSubscription } from './remote-runtime-subscription-dial'

let server: WebSocketServer | null = null

afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()))
  server = null
})

it('rejects instead of throwing when the host latched to v2 before a legacy hello is sent', async () => {
  server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await new Promise<void>((resolve) => server!.once('listening', resolve))
  const address = server.address()
  const port = typeof address === 'object' && address ? address.port : 0
  const hostPublicKeyB64 = Buffer.from(nacl.box.keyPair().publicKey).toString('base64')

  const dial = dialRemoteRuntimeSubscription({
    connection: {
      endpoint: `ws://127.0.0.1:${port}`,
      hostPublicKeyB64,
      credential: { kind: 'token', deviceToken: 'device-token' }
    },
    handshake: {
      ...createPairedE2EEClientHandshake({
        primitives: NODE_PAIRED_E2EE_PRIMITIVES,
        hostPublicKeyB64,
        framing: 'legacy',
        legacyGate: { mayUseLegacy: () => false }
      }),
      v2Refusal: () => null
    },
    method: 'test.subscribe',
    requestId: 'request-1',
    serializedRequest: '{}',
    timeoutMs: 5_000,
    callbacks: { onResponse: () => {}, onError: () => {} }
  })

  await expect(dial).rejects.toThrow('host is latched to E2EE v2; refusing legacy hello')
})
