import { isPlainRecord } from '../../validation/plain-record'
import { decodeCanonicalBase64Fixed } from './canonical-base64'

export const MOBILE_E2EE_V2_PROTOCOL = 'orca-mobile-e2ee'
export const MOBILE_E2EE_V2_TRANSCRIPT_DOMAIN = 'orca-mobile-e2ee/v2/transcript'

export type MobileE2EETransport = 'direct' | 'relay'
export type MobileE2EEPayloadKind = 'text' | 'binary'
export type MobileE2EEV2Cipher = 'xsalsa20-poly1305' | 'aes-256-gcm'

export type MobileE2EEV2Context = {
  protocol: typeof MOBILE_E2EE_V2_PROTOCOL
  initiator: 'mobile'
  responder: 'desktop'
  transport: MobileE2EETransport
  relayHostId?: string
}

export type MobileE2EEV2Hello = {
  type: 'e2ee_hello'
  v: 2
  clientPublicKeyB64: string
  clientNonceB64: string
  capabilities: {
    framing: [2]
    payloadKinds: ['text', 'binary']
    ciphers?: readonly MobileE2EEV2Cipher[]
  }
  context: MobileE2EEV2Context
}

export type MobileE2EEV2Ready = {
  type: 'e2ee_ready'
  v: 2
  desktopPublicKeyB64: string
  clientNonceB64: string
  desktopNonceB64: string
  selection: {
    framing: 2
    payloadKinds: ['text', 'binary']
    cipher?: MobileE2EEV2Cipher
  }
  context: MobileE2EEV2Context
}

export type MobileE2EEV2Handshake = {
  hello: MobileE2EEV2Hello
  ready: MobileE2EEV2Ready
  clientPublicKey: Uint8Array
  desktopPublicKey: Uint8Array
  clientNonce: Uint8Array
  desktopNonce: Uint8Array
}

const BASE64URL_16_PATTERN = /^[A-Za-z0-9_-]{16}$/
const HELLO_KEYS = [
  'type',
  'v',
  'clientPublicKeyB64',
  'clientNonceB64',
  'capabilities',
  'context'
] as const
const READY_KEYS = [
  'type',
  'v',
  'desktopPublicKeyB64',
  'clientNonceB64',
  'desktopNonceB64',
  'selection',
  'context'
] as const
const CONTEXT_RELAY_KEYS = [
  'protocol',
  'initiator',
  'responder',
  'transport',
  'relayHostId'
] as const
const CONTEXT_DIRECT_KEYS = ['protocol', 'initiator', 'responder', 'transport'] as const
const CAPABILITIES_KEYS = ['framing', 'payloadKinds'] as const
const CAPABILITIES_WITH_CIPHERS_KEYS = ['framing', 'payloadKinds', 'ciphers'] as const
const SELECTION_KEYS = ['framing', 'payloadKinds'] as const
const SELECTION_WITH_CIPHER_KEYS = ['framing', 'payloadKinds', 'cipher'] as const

let textEncoder: TextEncoder | null = null
const utf8 = (value: string): Uint8Array => (textEncoder ??= new TextEncoder()).encode(value)

type TranscriptFieldNames = {
  readonly domain: Uint8Array
  readonly domainValue: Uint8Array
  readonly m2dType: Uint8Array
  readonly m2dVersion: Uint8Array
  readonly m2dClientPk: Uint8Array
  readonly m2dClientNonce: Uint8Array
  readonly m2dCapFraming: Uint8Array
  readonly m2dCapKinds: Uint8Array
  readonly m2dCapCiphers: Uint8Array
  readonly m2dCtxProtocol: Uint8Array
  readonly m2dCtxInitiator: Uint8Array
  readonly m2dCtxResponder: Uint8Array
  readonly m2dCtxTransport: Uint8Array
  readonly m2dCtxRelayHostId: Uint8Array
  readonly d2mType: Uint8Array
  readonly d2mVersion: Uint8Array
  readonly d2mDesktopPk: Uint8Array
  readonly d2mClientNonceEcho: Uint8Array
  readonly d2mDesktopNonce: Uint8Array
  readonly d2mSelFraming: Uint8Array
  readonly d2mSelKinds: Uint8Array
  readonly d2mSelCipher: Uint8Array
  readonly d2mCtxProtocol: Uint8Array
  readonly d2mCtxInitiator: Uint8Array
  readonly d2mCtxResponder: Uint8Array
  readonly d2mCtxTransport: Uint8Array
  readonly d2mCtxRelayHostId: Uint8Array
}

let cachedFieldNames: TranscriptFieldNames | null = null

function getTranscriptFieldNames(): TranscriptFieldNames {
  return (cachedFieldNames ??= {
    domain: utf8('domain'),
    domainValue: utf8(MOBILE_E2EE_V2_TRANSCRIPT_DOMAIN),
    m2dType: utf8('mobile-to-desktop.type'),
    m2dVersion: utf8('mobile-to-desktop.version'),
    m2dClientPk: utf8('mobile-to-desktop.client-public-key'),
    m2dClientNonce: utf8('mobile-to-desktop.client-nonce'),
    m2dCapFraming: utf8('mobile-to-desktop.capabilities.framing'),
    m2dCapKinds: utf8('mobile-to-desktop.capabilities.payload-kinds'),
    m2dCapCiphers: utf8('mobile-to-desktop.capabilities.ciphers'),
    m2dCtxProtocol: utf8('mobile-to-desktop.context.protocol'),
    m2dCtxInitiator: utf8('mobile-to-desktop.context.initiator'),
    m2dCtxResponder: utf8('mobile-to-desktop.context.responder'),
    m2dCtxTransport: utf8('mobile-to-desktop.context.transport'),
    m2dCtxRelayHostId: utf8('mobile-to-desktop.context.relay-host-id'),
    d2mType: utf8('desktop-to-mobile.type'),
    d2mVersion: utf8('desktop-to-mobile.version'),
    d2mDesktopPk: utf8('desktop-to-mobile.desktop-public-key'),
    d2mClientNonceEcho: utf8('desktop-to-mobile.client-nonce-echo'),
    d2mDesktopNonce: utf8('desktop-to-mobile.desktop-nonce'),
    d2mSelFraming: utf8('desktop-to-mobile.selection.framing'),
    d2mSelKinds: utf8('desktop-to-mobile.selection.payload-kinds'),
    d2mSelCipher: utf8('desktop-to-mobile.selection.cipher'),
    d2mCtxProtocol: utf8('desktop-to-mobile.context.protocol'),
    d2mCtxInitiator: utf8('desktop-to-mobile.context.initiator'),
    d2mCtxResponder: utf8('desktop-to-mobile.context.responder'),
    d2mCtxTransport: utf8('desktop-to-mobile.context.transport'),
    d2mCtxRelayHostId: utf8('desktop-to-mobile.context.relay-host-id')
  })
}

function encodeTranscriptFields(
  names: readonly Uint8Array[],
  values: readonly Uint8Array[]
): Uint8Array {
  let totalBytes = 0
  for (let i = 0; i < names.length; i++) {
    totalBytes += 8 + names[i]!.length + values[i]!.length
  }
  const out = new Uint8Array(totalBytes)
  let offset = 0
  for (let i = 0; i < names.length; i++) {
    const name = names[i]!
    const value = values[i]!
    writeUint32BE(out, offset, name.length)
    offset += 4
    out.set(name, offset)
    offset += name.length
    writeUint32BE(out, offset, value.length)
    offset += 4
    out.set(value, offset)
    offset += value.length
  }
  return out
}

export function validateMobileE2EEV2Handshake(
  helloValue: unknown,
  readyValue: unknown
): MobileE2EEV2Handshake | null {
  if (
    !isExactRecord(helloValue, HELLO_KEYS) ||
    !isExactRecord(readyValue, READY_KEYS) ||
    helloValue.type !== 'e2ee_hello' ||
    helloValue.v !== 2 ||
    readyValue.type !== 'e2ee_ready' ||
    readyValue.v !== 2 ||
    !hasExactCapabilities(helloValue.capabilities) ||
    !hasMatchingSelection(helloValue.capabilities, readyValue.selection) ||
    readyValue.clientNonceB64 !== helloValue.clientNonceB64
  ) {
    return null
  }
  const helloContext = parseContext(helloValue.context)
  const readyContext = parseContext(readyValue.context)
  if (!helloContext || !readyContext || !contextsEqual(helloContext, readyContext)) {
    return null
  }

  const clientPublicKey = decodeCanonicalBase64Fixed(helloValue.clientPublicKeyB64, 32)
  const desktopPublicKey = decodeCanonicalBase64Fixed(readyValue.desktopPublicKeyB64, 32)
  const clientNonce = decodeCanonicalBase64Fixed(helloValue.clientNonceB64, 32)
  const desktopNonce = decodeCanonicalBase64Fixed(readyValue.desktopNonceB64, 32)
  if (!clientPublicKey || !desktopPublicKey || !clientNonce || !desktopNonce) {
    return null
  }

  return {
    hello: helloValue as MobileE2EEV2Hello,
    ready: readyValue as MobileE2EEV2Ready,
    clientPublicKey,
    desktopPublicKey,
    clientNonce,
    desktopNonce
  }
}

export function encodeMobileE2EEV2Transcript(handshake: MobileE2EEV2Handshake): Uint8Array {
  const { hello, ready } = handshake
  const f = getTranscriptFieldNames()
  const names: Uint8Array[] = [
    f.domain,
    f.m2dType,
    f.m2dVersion,
    f.m2dClientPk,
    f.m2dClientNonce,
    f.m2dCapFraming,
    f.m2dCapKinds
  ]
  const values: Uint8Array[] = [
    f.domainValue,
    utf8(hello.type),
    uint32(hello.v),
    handshake.clientPublicKey,
    handshake.clientNonce,
    encodeNumberList(hello.capabilities.framing),
    encodeStringList(hello.capabilities.payloadKinds)
  ]
  if (hello.capabilities.ciphers) {
    names.push(f.m2dCapCiphers)
    values.push(encodeStringList(hello.capabilities.ciphers))
  }
  names.push(
    f.m2dCtxProtocol,
    f.m2dCtxInitiator,
    f.m2dCtxResponder,
    f.m2dCtxTransport,
    f.m2dCtxRelayHostId,
    f.d2mType,
    f.d2mVersion,
    f.d2mDesktopPk,
    f.d2mClientNonceEcho,
    f.d2mDesktopNonce,
    f.d2mSelFraming,
    f.d2mSelKinds
  )
  values.push(
    utf8(hello.context.protocol),
    utf8(hello.context.initiator),
    utf8(hello.context.responder),
    utf8(hello.context.transport),
    utf8(hello.context.relayHostId ?? ''),
    utf8(ready.type),
    uint32(ready.v),
    handshake.desktopPublicKey,
    handshake.clientNonce,
    handshake.desktopNonce,
    uint32(ready.selection.framing),
    encodeStringList(ready.selection.payloadKinds)
  )
  if (ready.selection.cipher) {
    names.push(f.d2mSelCipher)
    values.push(utf8(ready.selection.cipher))
  }
  names.push(
    f.d2mCtxProtocol,
    f.d2mCtxInitiator,
    f.d2mCtxResponder,
    f.d2mCtxTransport,
    f.d2mCtxRelayHostId
  )
  values.push(
    utf8(ready.context.protocol),
    utf8(ready.context.initiator),
    utf8(ready.context.responder),
    utf8(ready.context.transport),
    utf8(ready.context.relayHostId ?? '')
  )
  return encodeTranscriptFields(names, values)
}

function parseContext(value: unknown): MobileE2EEV2Context | null {
  if (!isPlainRecord(value)) {
    return null
  }
  const transport = value.transport
  const keys = transport === 'relay' ? CONTEXT_RELAY_KEYS : CONTEXT_DIRECT_KEYS
  if (!isExactRecord(value, keys)) {
    return null
  }
  if (
    value.protocol !== MOBILE_E2EE_V2_PROTOCOL ||
    value.initiator !== 'mobile' ||
    value.responder !== 'desktop' ||
    (transport !== 'direct' && transport !== 'relay')
  ) {
    return null
  }
  if (
    transport === 'relay' &&
    (typeof value.relayHostId !== 'string' || !BASE64URL_16_PATTERN.test(value.relayHostId))
  ) {
    return null
  }
  return value as MobileE2EEV2Context
}

function isValidCipher(value: unknown): value is MobileE2EEV2Cipher {
  return value === 'xsalsa20-poly1305' || value === 'aes-256-gcm'
}

function hasValidCiphers(value: unknown): value is readonly MobileE2EEV2Cipher[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 2) {
    return false
  }
  for (let i = 0; i < value.length; i++) {
    if (!isValidCipher(value[i])) {
      return false
    }
  }
  return value.length === 1 || value[0] !== value[1]
}

function isTextBinaryPayloadKinds(value: unknown): boolean {
  return Array.isArray(value) && value.length === 2 && value[0] === 'text' && value[1] === 'binary'
}

function hasExactCapabilities(value: unknown): value is MobileE2EEV2Hello['capabilities'] {
  if (!isPlainRecord(value)) {
    return false
  }
  const hasCiphers = 'ciphers' in value
  return (
    isExactRecord(value, hasCiphers ? CAPABILITIES_WITH_CIPHERS_KEYS : CAPABILITIES_KEYS) &&
    Array.isArray(value.framing) &&
    value.framing.length === 1 &&
    value.framing[0] === 2 &&
    isTextBinaryPayloadKinds(value.payloadKinds) &&
    (!hasCiphers || hasValidCiphers(value.ciphers))
  )
}

function hasMatchingSelection(
  capabilities: MobileE2EEV2Hello['capabilities'],
  value: unknown
): boolean {
  const hasCiphers = capabilities.ciphers !== undefined
  return (
    isExactRecord(value, hasCiphers ? SELECTION_WITH_CIPHER_KEYS : SELECTION_KEYS) &&
    value.framing === 2 &&
    isTextBinaryPayloadKinds(value.payloadKinds) &&
    (!hasCiphers || (isValidCipher(value.cipher) && capabilities.ciphers!.includes(value.cipher)))
  )
}

function contextsEqual(left: MobileE2EEV2Context, right: MobileE2EEV2Context): boolean {
  return (
    left.protocol === right.protocol &&
    left.initiator === right.initiator &&
    left.responder === right.responder &&
    left.transport === right.transport &&
    left.relayHostId === right.relayHostId
  )
}

function encodeNumberList(values: readonly number[]): Uint8Array {
  const out = new Uint8Array(4 + values.length * 4)
  writeUint32BE(out, 0, values.length)
  for (let i = 0; i < values.length; i++) {
    writeUint32BE(out, 4 + i * 4, values[i]!)
  }
  return out
}

function encodeStringList(values: readonly string[]): Uint8Array {
  const encoded: Uint8Array[] = []
  let totalBytes = 4
  for (let i = 0; i < values.length; i++) {
    const bytes = utf8(values[i]!)
    encoded.push(bytes)
    totalBytes += 4 + bytes.length
  }
  const out = new Uint8Array(totalBytes)
  writeUint32BE(out, 0, values.length)
  let offset = 4
  for (let i = 0; i < encoded.length; i++) {
    const bytes = encoded[i]!
    writeUint32BE(out, offset, bytes.length)
    offset += 4
    out.set(bytes, offset)
    offset += bytes.length
  }
  return out
}

function uint32(value: number): Uint8Array {
  const bytes = new Uint8Array(4)
  writeUint32BE(bytes, 0, value)
  return bytes
}

function writeUint32BE(target: Uint8Array, offset: number, value: number): void {
  const u32 = value >>> 0
  target[offset] = (u32 >>> 24) & 0xff
  target[offset + 1] = (u32 >>> 16) & 0xff
  target[offset + 2] = (u32 >>> 8) & 0xff
  target[offset + 3] = u32 & 0xff
}

function isExactRecord(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (!isPlainRecord(value)) {
    return false
  }
  let ownCount = 0
  for (const key in value) {
    if (Object.hasOwn(value, key)) {
      ownCount++
    }
  }
  if (ownCount !== keys.length) {
    return false
  }
  for (let i = 0; i < keys.length; i++) {
    if (!Object.prototype.propertyIsEnumerable.call(value, keys[i]!)) {
      return false
    }
  }
  return true
}
