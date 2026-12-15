import {
  classifyPairedE2EEV2AuthReply,
  readStringField,
  rejectedReply,
  type PairedE2EEAuthReply
} from './paired-e2ee-auth-reply'
import { encodeDeviceProofMessage } from '../pairing/device-key-proof'
import type { TeammateViewAuth } from '../pairing/teammate-view-auth'
import type { MobileE2EETransport, MobileE2EEV2Cipher } from './mobile-e2ee-v2-contract'
import type { PairedE2EEKeyPair, PairedE2EEPrimitives } from './paired-e2ee-primitives'
import { PairedE2EEV2ClientSession } from './paired-e2ee-v2-client-session'

export type PairedE2EEFraming = 'legacy' | 'v2'

// Device-key/ticket credentials signed over the v2 transcript join this union. An owner's paired
// device acting in a teammate's workspace names it (teammate-view-auth.ts); only v2 carries that.
export type PairedE2EETokenCredential = {
  kind: 'token'
  deviceToken: string
  teammateView?: TeammateViewAuth
}
export type PairedE2EEAuthCredential = PairedE2EETokenCredential

// Sign the v2 auth transcript proof asynchronously (WebCrypto) or synchronously (mobile TweetNaCl).
export type PairedE2EEDeviceKeyCredential = {
  kind: 'device-key'
  deviceId: string
  /** A shared agent's teammate connection acting in another teammate's workspace (teammate-view-auth.ts). */
  teammateView?: TeammateViewAuth
} & (
  | { sign: (message: Uint8Array) => Promise<Uint8Array> }
  | { signProof: (transcriptHashB64: string) => string }
)

export type PairedE2EEReadyVerdict =
  | 'accepted'
  // Not JSON. Legacy clients treat this as an encrypted frame.
  | 'invalid'
  // JSON, but not a ready this hello accepts (wrong type, bad v2 transcript, re-keyed host).
  | 'unexpected'
  // A legacy ready from a host this client has seen speak v2.
  | 'downgrade_refused'

type PairedAuthOptions = { clientCapabilities?: readonly string[]; mobileAccessProof?: string }

export { classifyPairedE2EEV2AuthReply, type PairedE2EEAuthReply } from './paired-e2ee-auth-reply'

export type PairedE2EEChannel = {
  sealText: (plaintext: string) => string
  // null = not authentic (or not yet keyed).
  openText: (frame: string) => string | null
  sealBinary: (plaintext: Uint8Array) => Uint8Array<ArrayBuffer>
  openBinary: (frame: Uint8Array) => Uint8Array | null
}

// The client side of the per-host "v2 seen" latch. Only legacy framing consults it.
export type PairedE2EELegacyGate = {
  mayUseLegacy: () => boolean
}

export class PairedE2EEDowngradeError extends Error {
  constructor(stage: 'hello' | 'auth') {
    super(`host is latched to E2EE v2; refusing legacy ${stage}`)
  }
}

export type PairedE2EEClientHandshake = {
  readonly framing: PairedE2EEFraming
  // Valid once the ready is accepted (legacy: immediately).
  readonly channel: PairedE2EEChannel
  // Throws PairedE2EEDowngradeError for a legacy hello to a latched host.
  helloText: () => string
  precomputeSharedSecret?: () => void
  acceptReadyText: (frame: string) => PairedE2EEReadyVerdict
  // This v2 connection’s transcript hash after ready; null for legacy framing.
  transcriptHashB64: () => string | null
  sealAuth: (
    credential: PairedE2EEAuthCredential | PairedE2EEDeviceKeyCredential,
    options?: PairedAuthOptions
  ) => Promise<string>
  sealAuthSync?: (
    credential: PairedE2EEAuthCredential | PairedE2EEDeviceKeyCredential,
    options?: PairedAuthOptions
  ) => string | null
  classifyAuthReply: (plaintext: string, requireMobileHostProof?: boolean) => PairedE2EEAuthReply
  /** Optional host capability observer invoked when a status response arrives on this channel. */
  observeStatusResult?: (result: unknown) => void
}

export type PairedE2EEClientHandshakeArgs = {
  primitives: PairedE2EEPrimitives
  hostPublicKeyB64: string
  framing: PairedE2EEFraming
  transport?: MobileE2EETransport
  relayHostId?: string
  legacyGate?: PairedE2EELegacyGate
  // Runtime clients pass their structure-limited parser and size-limited serializer.
  parseJson?: (text: string) => unknown
  serializeJson?: (value: unknown) => string
  // Runtime clients need capabilities on v2 token auth; hosts before this field answer bad_auth.
  v2TokenCapabilities?: boolean
  ciphers?: readonly MobileE2EEV2Cipher[]
  clientKeyPair?: PairedE2EEKeyPair
  clientNonce?: Uint8Array
}

export function createPairedE2EEClientHandshake(
  args: PairedE2EEClientHandshakeArgs
): PairedE2EEClientHandshake {
  return args.framing === 'v2' ? createV2Handshake(args) : createLegacyHandshake(args)
}

function createLegacyHandshake(args: PairedE2EEClientHandshakeArgs): PairedE2EEClientHandshake {
  const { primitives } = args
  const parseJson = args.parseJson ?? JSON.parse
  const serializeJson = args.serializeJson ?? JSON.stringify
  const mayUseLegacy = (): boolean => args.legacyGate?.mayUseLegacy() ?? true
  const keyPair = args.clientKeyPair ?? primitives.generateKeyPair()
  const channel = createPairedE2EELegacyChannel(
    primitives,
    primitives.deriveSharedKey(
      keyPair.secretKey,
      primitives.publicKeyFromBase64(args.hostPublicKeyB64)
    )
  )
  return {
    framing: 'legacy',
    channel,
    helloText: () => {
      if (!mayUseLegacy()) {
        throw new PairedE2EEDowngradeError('hello')
      }
      return JSON.stringify({
        type: 'e2ee_hello',
        publicKeyB64: primitives.publicKeyToBase64(keyPair.publicKey)
      })
    },
    acceptReadyText: (frame) => {
      const ready = parseJsonOrUndefined(frame, parseJson)
      if (ready === undefined) {
        return 'invalid'
      }
      if (readStringField(ready, 'type') !== 'e2ee_ready') {
        return 'unexpected'
      }
      // Another socket may have latched v2 while this one dialed; recheck downgrade policy.
      return mayUseLegacy() ? 'accepted' : 'downgrade_refused'
    },
    transcriptHashB64: () => null,
    sealAuth: async (credential, options) => {
      // A view the legacy auth can't name must never sign in as the plain device.
      if (credential.kind !== 'token' || credential.teammateView || options?.mobileAccessProof) {
        throw new Error('device-key credentials need E2EE v2')
      }
      if (!mayUseLegacy()) {
        throw new PairedE2EEDowngradeError('auth')
      }
      return channel.sealText(
        serializeJson({
          type: 'e2ee_auth',
          deviceToken: credential.deviceToken,
          ...(options?.clientCapabilities ? { clientCapabilities: options.clientCapabilities } : {})
        })
      )
    },
    classifyAuthReply: (plaintext) => {
      const reply = parseJsonOrUndefined(plaintext, parseJson)
      if (reply === undefined) {
        return { kind: 'invalid' }
      }
      const type = readStringField(reply, 'type')
      return type === 'e2ee_authenticated' ? { kind: 'authenticated' } : rejectedReply(reply)
    }
  }
}

export function createPairedE2EELegacyChannel(
  primitives: PairedE2EEPrimitives,
  sharedKey: Uint8Array
): PairedE2EEChannel {
  return {
    sealText: (plaintext) => primitives.sealLegacyText(plaintext, sharedKey),
    openText: (frame) => primitives.openLegacyText(frame, sharedKey),
    sealBinary: (plaintext) => primitives.sealLegacyBinary(plaintext, sharedKey),
    openBinary: (frame) => primitives.openLegacyBinary(frame, sharedKey)
  }
}

function createV2Handshake(args: PairedE2EEClientHandshakeArgs): PairedE2EEClientHandshake {
  const parseJson = args.parseJson ?? JSON.parse
  const serializeJson = args.serializeJson ?? JSON.stringify
  if (!args.transport) {
    throw new Error('E2EE v2 handshake requires a transport context')
  }
  const session = PairedE2EEV2ClientSession.create({
    primitives: args.primitives,
    desktopPublicKeyB64: args.hostPublicKeyB64,
    transport: args.transport,
    relayHostId: args.relayHostId,
    ciphers: args.ciphers,
    clientKeyPair: args.clientKeyPair,
    clientNonce: args.clientNonce
  })
  const sealTokenAuth = (
    credential: PairedE2EETokenCredential,
    options?: PairedAuthOptions
  ): string => {
    const transcriptHashB64 = session.transcriptHashB64
    const capabilities = args.v2TokenCapabilities ? options?.clientCapabilities : undefined
    return session.sealText(
      serializeJson({
        ...pairedE2EEV2TokenAuth(transcriptHashB64, credential.deviceToken),
        ...(capabilities && { clientCapabilities: capabilities }),
        ...(credential.teammateView && { teammateView: credential.teammateView }),
        ...(options?.mobileAccessProof && { mobileAccessProof: options.mobileAccessProof })
      })
    )
  }
  const sealDeviceKeyAuth = (
    credential: PairedE2EEDeviceKeyCredential,
    deviceProofB64: string,
    options?: PairedAuthOptions
  ): string =>
    session.sealText(
      serializeJson({
        ...pairedE2EEV2DeviceKeyAuth(
          session.transcriptHashB64,
          credential.deviceId,
          deviceProofB64
        ),
        ...(options?.clientCapabilities && { clientCapabilities: options.clientCapabilities }),
        ...(credential.teammateView && { teammateView: credential.teammateView }),
        ...(options?.mobileAccessProof && { mobileAccessProof: options.mobileAccessProof })
      })
    )
  const sealSyncAuth = (
    credential: PairedE2EEAuthCredential | PairedE2EEDeviceKeyCredential,
    options?: PairedAuthOptions
  ): string | null =>
    credential.kind === 'token'
      ? sealTokenAuth(credential, options)
      : 'signProof' in credential
        ? sealDeviceKeyAuth(credential, credential.signProof(session.transcriptHashB64), options)
        : null
  return {
    framing: 'v2',
    channel: session,
    helloText: () => JSON.stringify(session.hello),
    precomputeSharedSecret: () => session.precomputeSharedSecret(),
    acceptReadyText: (frame) => {
      const ready = parseJsonOrUndefined(frame, parseJson)
      return ready === undefined
        ? 'invalid'
        : session.acceptReady(ready)
          ? 'accepted'
          : 'unexpected'
    },
    transcriptHashB64: () => (session.isReady ? session.transcriptHashB64 : null),
    sealAuthSync: sealSyncAuth,
    sealAuth: async (credential, options) => {
      const syncFrame = sealSyncAuth(credential, options)
      if (syncFrame !== null) {
        return syncFrame
      }
      if (credential.kind !== 'device-key' || !('sign' in credential)) {
        throw new Error('Unsupported E2EE v2 credential')
      }
      const sig = await credential.sign(
        encodeDeviceProofMessage('auth', args.primitives.decodeBase64(session.transcriptHashB64))
      )
      return sealDeviceKeyAuth(credential, args.primitives.encodeBase64(sig), options)
    },
    classifyAuthReply: (plaintext, requireMobileHostProof) => {
      const reply = parseJsonOrUndefined(plaintext, parseJson)
      return reply === undefined
        ? { kind: 'invalid' }
        : classifyPairedE2EEV2AuthReply(reply, session.transcriptHashB64, requireMobileHostProof)
    }
  }
}

export function pairedE2EEV2TokenAuth(
  transcriptHashB64: string,
  deviceToken: string
): { type: 'e2ee_auth'; v: 2; transcriptHashB64: string; deviceToken: string } {
  return { type: 'e2ee_auth', v: 2, transcriptHashB64, deviceToken }
}

export function pairedE2EEV2DeviceKeyAuth(
  transcriptHashB64: string,
  deviceId: string,
  deviceProofB64: string
): {
  type: 'e2ee_auth'
  v: 2
  transcriptHashB64: string
  deviceId: string
  deviceProofB64: string
} {
  return { type: 'e2ee_auth', v: 2, transcriptHashB64, deviceId, deviceProofB64 }
}

function parseJsonOrUndefined(text: string, parseJson: (text: string) => unknown): unknown {
  try {
    return parseJson(text)
  } catch {
    return undefined
  }
}
