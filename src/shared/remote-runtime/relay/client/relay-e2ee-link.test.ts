import nacl from 'tweetnacl'
import { describe, expect, it, vi } from 'vitest'
import {
  encodeMobileE2EEV2Transcript,
  validateMobileE2EEV2Handshake
} from '../../e2ee/mobile-e2ee-v2-contract'
import { sealMobileE2EEV2Frame } from '../../e2ee/mobile-e2ee-v2-framing'
import { derivePairedE2EEV2KeySchedule } from '../../e2ee/paired-e2ee-v2-key-schedule'
import { NODE_RELAY_CLIENT_PLATFORM } from './node/node-relay-client-platform'
import type { RelayClientSocketEvents } from './relay-client-platform'
import { RelayE2eeLink } from './relay-e2ee-link'

function link(order: string[]) {
  let events!: RelayClientSocketEvents
  const instance = new RelayE2eeLink({
    platform: {
      ...NODE_RELAY_CLIENT_PLATFORM,
      createSocket: (_url, socketEvents) => {
        events = socketEvents
        return {
          OPEN: 1,
          readyState: 1,
          bufferedAmount: 0,
          send: () => order.push('sent'),
          close: () => order.push('socket closed')
        }
      }
    },
    endpoint: { cellUrl: 'https://cell.example', relayHostId: 'AbCdEf0123_-xyZ9' },
    credential: 'invite',
    expectedCredentialKind: 'invite',
    authCredential: { kind: 'token', deviceToken: 'token' },
    desktopPublicKeyB64: Buffer.from(nacl.box.keyPair().publicKey).toString('base64'),
    onOpen: () => order.push('open'),
    onAuthenticated: () => {},
    onText: () => {},
    onBinary: () => {},
    onError: () => order.push('error')
  })
  return { instance, events: () => events }
}

describe('RelayE2eeLink', () => {
  it('rejects a malformed saved desktop key before opening any socket', () => {
    const createSocket = vi.fn()
    expect(
      () =>
        new RelayE2eeLink({
          platform: { ...NODE_RELAY_CLIENT_PLATFORM, createSocket },
          endpoint: { cellUrl: 'https://cell.example', relayHostId: 'AbCdEf0123_-xyZ9' },
          credential: 'resume-token',
          expectedCredentialKind: 'resume',
          authCredential: { kind: 'token', deviceToken: 'token' },
          desktopPublicKeyB64: 'not a key',
          onAuthenticated: () => {},
          onText: () => {},
          onBinary: () => {},
          onError: () => {}
        })
    ).toThrow()
    // A socket built before the throw would never be closed, and every retry would leak another.
    expect(createSocket).not.toHaveBeenCalled()
  })

  it('sends nothing and reports no open for a socket that opens after close()', () => {
    const order: string[] = []
    const { instance, events } = link(order)
    instance.close()
    events().onOpen()
    expect(order).toEqual(['socket closed'])
  })

  it('closes the socket before reporting a failure', async () => {
    const order: string[] = []
    const { events } = link(order)
    events().onMessage('not a relay hello')
    await vi.waitFor(() => expect(order).toContain('error'))
    expect(order).toEqual(['socket closed', 'error'])
  })

  it('dispatches post-hello text and binary frames directly to the channel without an extra inbound queue hop', async () => {
    const desktop = nacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(5))
    const sent: (string | Uint8Array)[] = []
    const texts: string[] = []
    const binaries: Uint8Array[] = []
    const errors: Error[] = []
    let authenticated = false
    let events!: RelayClientSocketEvents

    new RelayE2eeLink({
      platform: {
        ...NODE_RELAY_CLIENT_PLATFORM,
        createSocket: (_url, socketEvents) => {
          events = socketEvents
          return {
            OPEN: 1,
            readyState: 1,
            bufferedAmount: 0,
            send: (frame) => sent.push(frame),
            close: () => {}
          }
        }
      },
      endpoint: { cellUrl: 'https://cell.example', relayHostId: 'AbCdEf0123_-xyZ9' },
      credential: 'invite',
      expectedCredentialKind: 'invite',
      authCredential: { kind: 'token', deviceToken: 'token' },
      desktopPublicKeyB64: Buffer.from(desktop.publicKey).toString('base64'),
      onAuthenticated: () => {
        authenticated = true
      },
      onText: (plaintext) => texts.push(plaintext),
      onBinary: (plaintext) => binaries.push(plaintext),
      onError: (error) => errors.push(error)
    })

    events.onOpen()
    events.onMessage(
      JSON.stringify({
        type: 'relay-hello',
        ok: true,
        credentialKind: 'invite',
        leaseExpiresAt: 1_700_000_060_000
      })
    )
    const hello: unknown = JSON.parse(String(sent[1]))
    if (
      typeof hello !== 'object' ||
      hello === null ||
      !('clientNonceB64' in hello) ||
      !('context' in hello)
    ) {
      throw new Error('expected e2ee_hello object')
    }
    const ready = {
      type: 'e2ee_ready',
      v: 2,
      desktopPublicKeyB64: Buffer.from(desktop.publicKey).toString('base64'),
      clientNonceB64: hello.clientNonceB64,
      desktopNonceB64: Buffer.from(new Uint8Array(32).fill(6)).toString('base64'),
      selection: { framing: 2, payloadKinds: ['text', 'binary'] },
      context: hello.context
    }
    const handshake = validateMobileE2EEV2Handshake(hello, ready)
    if (!handshake) {
      throw new Error('handshake validation failed')
    }
    const sharedSecret = nacl.box.before(handshake.clientPublicKey, desktop.secretKey)
    const schedule = derivePairedE2EEV2KeySchedule({
      sharedSecret,
      transcript: encodeMobileE2EEV2Transcript(handshake),
      clientNonce: handshake.clientNonce,
      desktopNonce: handshake.desktopNonce
    })

    events.onMessage(JSON.stringify(ready))
    const authAck = Buffer.from(
      sealMobileE2EEV2Frame({
        payload: new TextEncoder().encode(
          JSON.stringify({
            type: 'e2ee_authenticated',
            v: 2,
            transcriptHashB64: Buffer.from(schedule.transcriptHash).toString('base64')
          })
        ),
        key: schedule.desktopToMobileKey,
        sessionId: schedule.sessionId,
        direction: 'desktop-to-mobile',
        payloadKind: 'text',
        counter: 0n
      })
    ).toString('base64')
    events.onMessage(authAck)
    await vi.waitFor(() => expect(authenticated).toBe(true))

    const sealedText = Buffer.from(
      sealMobileE2EEV2Frame({
        payload: new TextEncoder().encode('hello-fast-path'),
        key: schedule.desktopToMobileKey,
        sessionId: schedule.sessionId,
        direction: 'desktop-to-mobile',
        payloadKind: 'text',
        counter: 1n
      })
    ).toString('base64')
    const sealedBinary = sealMobileE2EEV2Frame({
      payload: new Uint8Array([1, 2, 3, 4]),
      key: schedule.desktopToMobileKey,
      sessionId: schedule.sessionId,
      direction: 'desktop-to-mobile',
      payloadKind: 'binary',
      counter: 2n
    })

    // Single inbound queue + sync binary decode deliver each frame in one microtask tick.
    events.onMessage(sealedText)
    await Promise.resolve()
    expect(texts).toEqual(['hello-fast-path'])
    // Let WsInboundMessageQueue's trailing .catch() settle before measuring the next frame's tick count.
    await Promise.resolve()

    events.onMessage(sealedBinary)
    await Promise.resolve()
    expect(binaries).toEqual([new Uint8Array([1, 2, 3, 4])])
    expect(errors).toEqual([])
  })

  it('returns false from sendText when the ready outbound queue fails to send synchronously', async () => {
    const desktop = nacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(7))
    const sent: (string | Uint8Array)[] = []
    let failNextSend = false
    let authenticated = false
    let events!: RelayClientSocketEvents

    const instance = new RelayE2eeLink({
      platform: {
        ...NODE_RELAY_CLIENT_PLATFORM,
        createSocket: (_url, socketEvents) => {
          events = socketEvents
          return {
            OPEN: 1,
            readyState: 1,
            bufferedAmount: 0,
            send: (frame) => {
              if (failNextSend) {
                throw new Error('socket closed')
              }
              sent.push(frame)
            },
            close: () => {}
          }
        }
      },
      endpoint: { cellUrl: 'https://cell.example', relayHostId: 'AbCdEf0123_-xyZ9' },
      credential: 'invite',
      expectedCredentialKind: 'invite',
      authCredential: { kind: 'token', deviceToken: 'token' },
      desktopPublicKeyB64: Buffer.from(desktop.publicKey).toString('base64'),
      onAuthenticated: () => {
        authenticated = true
      },
      onText: () => {},
      onBinary: () => {},
      onError: () => {}
    })

    events.onOpen()
    events.onMessage(
      JSON.stringify({
        type: 'relay-hello',
        ok: true,
        credentialKind: 'invite',
        leaseExpiresAt: 1_700_000_060_000
      })
    )
    const hello: unknown = JSON.parse(String(sent[1]))
    if (
      typeof hello !== 'object' ||
      hello === null ||
      !('clientNonceB64' in hello) ||
      !('context' in hello)
    ) {
      throw new Error('expected e2ee_hello object')
    }
    const ready = {
      type: 'e2ee_ready',
      v: 2,
      desktopPublicKeyB64: Buffer.from(desktop.publicKey).toString('base64'),
      clientNonceB64: hello.clientNonceB64,
      desktopNonceB64: Buffer.from(new Uint8Array(32).fill(8)).toString('base64'),
      selection: { framing: 2, payloadKinds: ['text', 'binary'] },
      context: hello.context
    }
    const handshake = validateMobileE2EEV2Handshake(hello, ready)
    if (!handshake) {
      throw new Error('handshake validation failed')
    }
    const sharedSecret = nacl.box.before(handshake.clientPublicKey, desktop.secretKey)
    const schedule = derivePairedE2EEV2KeySchedule({
      sharedSecret,
      transcript: encodeMobileE2EEV2Transcript(handshake),
      clientNonce: handshake.clientNonce,
      desktopNonce: handshake.desktopNonce
    })

    events.onMessage(JSON.stringify(ready))
    events.onMessage(
      Buffer.from(
        sealMobileE2EEV2Frame({
          payload: new TextEncoder().encode(
            JSON.stringify({
              type: 'e2ee_authenticated',
              v: 2,
              transcriptHashB64: Buffer.from(schedule.transcriptHash).toString('base64')
            })
          ),
          key: schedule.desktopToMobileKey,
          sessionId: schedule.sessionId,
          direction: 'desktop-to-mobile',
          payloadKind: 'text',
          counter: 0n
        })
      ).toString('base64')
    )
    await vi.waitFor(() => expect(authenticated).toBe(true))

    failNextSend = true
    expect(instance.sendText('{"id":"1"}')).toBe(false)
  })
})
