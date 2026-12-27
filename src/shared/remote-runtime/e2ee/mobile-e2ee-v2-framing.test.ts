import { describe, expect, it } from 'vitest'
import {
  encodeMobileE2EEV2Transcript,
  validateMobileE2EEV2Handshake
} from './mobile-e2ee-v2-contract'
import { openMobileE2EEV2Frame, sealMobileE2EEV2Frame } from './mobile-e2ee-v2-framing'
import {
  NODE_PAIRED_E2EE_PRIMITIVES,
  openNodeAes256Gcm,
  sealNodeAes256Gcm
} from './node/paired-e2ee-node-primitives'
import { PairedE2EEV2ClientSession } from './paired-e2ee-v2-client-session'

const key = new Uint8Array(32).fill(7)
const sessionId = new Uint8Array(32).fill(8)
const payload = new TextEncoder().encode('e2ee-auth')

describe('mobile E2EE v2 framing', () => {
  it('round-trips counter-zero auth with the fixed nonce layout', () => {
    const frame = sealMobileE2EEV2Frame({
      payload,
      key,
      sessionId,
      direction: 'mobile-to-desktop',
      payloadKind: 'text',
      counter: 0n
    })

    expect(Buffer.from(frame.subarray(0, 24)).toString('hex')).toBe(
      '080808080808080808080808020000000000000000000000'
    )
    expect(
      openMobileE2EEV2Frame({
        frame,
        key,
        sessionId,
        direction: 'mobile-to-desktop',
        payloadKind: 'text',
        expectedCounter: 0n
      })
    ).toEqual(payload)
  })

  it('rejects replay, gap, reflection, kind confusion, and cross-session frames', () => {
    const frame = sealMobileE2EEV2Frame({
      payload,
      key,
      sessionId,
      direction: 'mobile-to-desktop',
      payloadKind: 'binary',
      counter: 4n
    })
    const attempt = (overrides: Partial<Parameters<typeof openMobileE2EEV2Frame>[0]>) =>
      openMobileE2EEV2Frame({
        frame,
        key,
        sessionId,
        direction: 'mobile-to-desktop',
        payloadKind: 'binary',
        expectedCounter: 4n,
        ...overrides
      })

    expect(attempt({})).toEqual(payload)
    expect(attempt({ expectedCounter: 3n })).toBeNull()
    expect(attempt({ expectedCounter: 5n })).toBeNull()
    expect(attempt({ direction: 'desktop-to-mobile' })).toBeNull()
    expect(attempt({ payloadKind: 'text' })).toBeNull()
    expect(attempt({ sessionId: new Uint8Array(32).fill(9) })).toBeNull()
    // Flip a late sessionId byte (outside the 2-byte IV prefix) to prove full-session AAD binding.
    const lateSessionId = sessionId.slice()
    lateSessionId[31]! ^= 0x01
    expect(attempt({ sessionId: lateSessionId })).toBeNull()
  })

  it('round-trips AES-256-GCM frames and rejects tamper, replay, reflection, kind confusion, and cross-session', () => {
    const frame = sealMobileE2EEV2Frame({
      payload,
      key,
      sessionId,
      direction: 'desktop-to-mobile',
      payloadKind: 'binary',
      counter: 7n,
      cipher: 'aes-256-gcm',
      sealAes256Gcm: sealNodeAes256Gcm
    })
    const attempt = (overrides: Partial<Parameters<typeof openMobileE2EEV2Frame>[0]>) =>
      openMobileE2EEV2Frame({
        frame,
        key,
        sessionId,
        direction: 'desktop-to-mobile',
        payloadKind: 'binary',
        expectedCounter: 7n,
        cipher: 'aes-256-gcm',
        openAes256Gcm: openNodeAes256Gcm,
        ...overrides
      })

    expect(attempt({})).toEqual(payload)
    expect(attempt({ expectedCounter: 6n })).toBeNull()
    expect(attempt({ expectedCounter: 8n })).toBeNull()
    expect(attempt({ direction: 'mobile-to-desktop' })).toBeNull()
    expect(attempt({ payloadKind: 'text' })).toBeNull()
    expect(attempt({ sessionId: new Uint8Array(32).fill(9) })).toBeNull()
    // Flip a late sessionId byte (outside the 2-byte IV prefix) to prove full-session AAD binding.
    const lateSessionId = sessionId.slice()
    lateSessionId[31]! ^= 0x01
    expect(attempt({ sessionId: lateSessionId })).toBeNull()

    // Tampering with IV, auth tag, or ciphertext must fail authentication.
    for (const index of [0, 12, frame.length - 1]) {
      const tampered = frame.slice()
      tampered[index]! ^= 0x01
      expect(attempt({ frame: tampered })).toBeNull()
    }
  })

  it('binds cipher negotiation into the v2 handshake transcript and rejects unoffered or stripped ciphers', () => {
    const serverKeys = NODE_PAIRED_E2EE_PRIMITIVES.generateKeyPair()
    const client = PairedE2EEV2ClientSession.create({
      primitives: NODE_PAIRED_E2EE_PRIMITIVES,
      desktopPublicKeyB64: NODE_PAIRED_E2EE_PRIMITIVES.publicKeyToBase64(serverKeys.publicKey),
      transport: 'direct',
      ciphers: ['aes-256-gcm', 'xsalsa20-poly1305']
    })
    const desktopNonceB64 = NODE_PAIRED_E2EE_PRIMITIVES.encodeBase64(new Uint8Array(32).fill(3))
    const baseReady = {
      type: 'e2ee_ready' as const,
      v: 2 as const,
      desktopPublicKeyB64: NODE_PAIRED_E2EE_PRIMITIVES.publicKeyToBase64(serverKeys.publicKey),
      clientNonceB64: client.hello.clientNonceB64,
      desktopNonceB64,
      context: client.hello.context
    }

    // Missing selection.cipher when client offered ciphers must be rejected.
    expect(
      validateMobileE2EEV2Handshake(client.hello, {
        ...baseReady,
        selection: { framing: 2, payloadKinds: ['text', 'binary'] }
      })
    ).toBeNull()

    // Valid negotiated cipher succeeds and changes the transcript relative to xsalsa20-poly1305.
    const gcmHandshake = validateMobileE2EEV2Handshake(client.hello, {
      ...baseReady,
      selection: { framing: 2, payloadKinds: ['text', 'binary'], cipher: 'aes-256-gcm' }
    })
    const naclHandshake = validateMobileE2EEV2Handshake(client.hello, {
      ...baseReady,
      selection: { framing: 2, payloadKinds: ['text', 'binary'], cipher: 'xsalsa20-poly1305' }
    })
    expect(gcmHandshake).not.toBeNull()
    expect(naclHandshake).not.toBeNull()
    expect(encodeMobileE2EEV2Transcript(gcmHandshake!)).not.toEqual(
      encodeMobileE2EEV2Transcript(naclHandshake!)
    )
  })
})
