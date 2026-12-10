import {
  concatBytes,
  decodeCanonicalBase64Bytes,
  encodeNumberList,
  encodeStringList,
  isExactRecord,
  isRecord,
  uint32,
  utf8
} from './mobile-e2ee-v2-codec'

export const MOBILE_E2EE_V2_PROTOCOL = 'orca-mobile-e2ee'
export const MOBILE_E2EE_V2_TRANSCRIPT_DOMAIN = 'orca-mobile-e2ee/v2/transcript'

export type MobileE2EETransport = 'direct' | 'relay'
export type MobileE2EEPayloadKind = 'text' | 'binary'
export type MobileE2EEV2Cipher = 'xsalsa20-poly1305' | 'aes-256-gcm'
// Hybrid: X25519 keeps classical security if ML-KEM breaks; ML-KEM-768 protects recorded traffic from quantum decryption.
export type MobileE2EEV2Kem = 'mlkem768-x25519'
export const MLKEM768_PUBLIC_KEY_BYTES = 1184
export const MLKEM768_CIPHERTEXT_BYTES = 1088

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
  // Present exactly when capabilities.kems is.
  clientKemPublicKeyB64?: string
  capabilities: {
    framing: [2]
    payloadKinds: ['text', 'binary']
    ciphers?: readonly MobileE2EEV2Cipher[]
    kems?: readonly MobileE2EEV2Kem[]
  }
  context: MobileE2EEV2Context
}

export type MobileE2EEV2Ready = {
  type: 'e2ee_ready'
  v: 2
  desktopPublicKeyB64: string
  clientNonceB64: string
  desktopNonceB64: string
  // Present exactly when selection.kem is.
  kemCiphertextB64?: string
  selection: {
    framing: 2
    payloadKinds: ['text', 'binary']
    cipher?: MobileE2EEV2Cipher
    kem?: MobileE2EEV2Kem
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
  clientKemPublicKey?: Uint8Array
  kemCiphertext?: Uint8Array
}

const BASE64URL_16_PATTERN = /^[A-Za-z0-9_-]{16}$/

export function validateMobileE2EEV2Handshake(
  helloValue: unknown,
  readyValue: unknown
): MobileE2EEV2Handshake | null {
  const offersKem = isRecord(helloValue) && 'clientKemPublicKeyB64' in helloValue
  if (
    !isExactRecord(helloValue, [
      'type',
      'v',
      'clientPublicKeyB64',
      'clientNonceB64',
      'capabilities',
      'context',
      ...(offersKem ? ['clientKemPublicKeyB64'] : [])
    ]) ||
    !isExactRecord(readyValue, [
      'type',
      'v',
      'desktopPublicKeyB64',
      'clientNonceB64',
      'desktopNonceB64',
      'selection',
      'context',
      ...(offersKem ? ['kemCiphertextB64'] : [])
    ]) ||
    helloValue.type !== 'e2ee_hello' ||
    helloValue.v !== 2 ||
    readyValue.type !== 'e2ee_ready' ||
    readyValue.v !== 2 ||
    !hasExactCapabilities(helloValue.capabilities) ||
    offersKem !== (helloValue.capabilities.kems !== undefined) ||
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

  const clientPublicKey = decodeCanonicalBase64Bytes(helloValue.clientPublicKeyB64, 32)
  const desktopPublicKey = decodeCanonicalBase64Bytes(readyValue.desktopPublicKeyB64, 32)
  const clientNonce = decodeCanonicalBase64Bytes(helloValue.clientNonceB64, 32)
  const desktopNonce = decodeCanonicalBase64Bytes(readyValue.desktopNonceB64, 32)
  if (!clientPublicKey || !desktopPublicKey || !clientNonce || !desktopNonce) {
    return null
  }
  let kemFields: Pick<MobileE2EEV2Handshake, 'clientKemPublicKey' | 'kemCiphertext'> = {}
  if (offersKem) {
    const clientKemPublicKey = decodeCanonicalBase64Bytes(
      helloValue.clientKemPublicKeyB64,
      MLKEM768_PUBLIC_KEY_BYTES
    )
    const kemCiphertext = decodeCanonicalBase64Bytes(
      readyValue.kemCiphertextB64,
      MLKEM768_CIPHERTEXT_BYTES
    )
    if (!clientKemPublicKey || !kemCiphertext) {
      return null
    }
    kemFields = { clientKemPublicKey, kemCiphertext }
  }

  return {
    hello: helloValue as MobileE2EEV2Hello,
    ready: readyValue as MobileE2EEV2Ready,
    clientPublicKey,
    desktopPublicKey,
    clientNonce,
    desktopNonce,
    ...kemFields
  }
}

export function encodeMobileE2EEV2Transcript(handshake: MobileE2EEV2Handshake): Uint8Array {
  const { hello, ready } = handshake
  const contextFields = (
    prefix: 'mobile-to-desktop' | 'desktop-to-mobile',
    ctx: MobileE2EEV2Context
  ): [string, Uint8Array][] => [
    [`${prefix}.context.protocol`, utf8(ctx.protocol)],
    [`${prefix}.context.initiator`, utf8(ctx.initiator)],
    [`${prefix}.context.responder`, utf8(ctx.responder)],
    [`${prefix}.context.transport`, utf8(ctx.transport)],
    [`${prefix}.context.relay-host-id`, utf8(ctx.relayHostId ?? '')]
  ]
  const fields: [string, Uint8Array][] = [
    ['domain', utf8(MOBILE_E2EE_V2_TRANSCRIPT_DOMAIN)],
    ['mobile-to-desktop.type', utf8(hello.type)],
    ['mobile-to-desktop.version', uint32(hello.v)],
    ['mobile-to-desktop.client-public-key', handshake.clientPublicKey],
    ['mobile-to-desktop.client-nonce', handshake.clientNonce],
    ['mobile-to-desktop.capabilities.framing', encodeNumberList(hello.capabilities.framing)],
    [
      'mobile-to-desktop.capabilities.payload-kinds',
      encodeStringList(hello.capabilities.payloadKinds)
    ]
  ]
  if (hello.capabilities.ciphers) {
    fields.push([
      'mobile-to-desktop.capabilities.ciphers',
      encodeStringList(hello.capabilities.ciphers)
    ])
  }
  // Conditional fields keep classical transcripts byte-identical to pre-KEM peers.
  if (hello.capabilities.kems && handshake.clientKemPublicKey) {
    fields.push(
      ['mobile-to-desktop.capabilities.kems', encodeStringList(hello.capabilities.kems)],
      ['mobile-to-desktop.client-kem-public-key', handshake.clientKemPublicKey]
    )
  }
  fields.push(
    ...contextFields('mobile-to-desktop', hello.context),
    ['desktop-to-mobile.type', utf8(ready.type)],
    ['desktop-to-mobile.version', uint32(ready.v)],
    ['desktop-to-mobile.desktop-public-key', handshake.desktopPublicKey],
    ['desktop-to-mobile.client-nonce-echo', handshake.clientNonce],
    ['desktop-to-mobile.desktop-nonce', handshake.desktopNonce],
    ['desktop-to-mobile.selection.framing', uint32(ready.selection.framing)],
    ['desktop-to-mobile.selection.payload-kinds', encodeStringList(ready.selection.payloadKinds)]
  )
  if (ready.selection.cipher) {
    fields.push(['desktop-to-mobile.selection.cipher', utf8(ready.selection.cipher)])
  }
  if (ready.selection.kem && handshake.kemCiphertext) {
    fields.push(
      ['desktop-to-mobile.selection.kem', utf8(ready.selection.kem)],
      ['desktop-to-mobile.kem-ciphertext', handshake.kemCiphertext]
    )
  }
  fields.push(...contextFields('desktop-to-mobile', ready.context))
  return concatBytes(
    fields.map(([name, value]) =>
      concatBytes([uint32(utf8(name).length), utf8(name), uint32(value.length), value])
    )
  )
}

function parseContext(value: unknown): MobileE2EEV2Context | null {
  if (!isRecord(value)) {
    return null
  }
  const transport = value.transport
  const keys =
    transport === 'relay'
      ? ['protocol', 'initiator', 'responder', 'transport', 'relayHostId']
      : ['protocol', 'initiator', 'responder', 'transport']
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
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= 2 &&
    value.every(isValidCipher) &&
    new Set(value).size === value.length
  )
}

const isValidKem = (value: unknown): value is MobileE2EEV2Kem => value === 'mlkem768-x25519'

function hasValidKems(value: unknown): value is readonly MobileE2EEV2Kem[] {
  return Array.isArray(value) && value.length === 1 && isValidKem(value[0])
}

function isTextBinaryPayloadKinds(value: unknown): boolean {
  return Array.isArray(value) && value.length === 2 && value[0] === 'text' && value[1] === 'binary'
}

function hasExactCapabilities(value: unknown): value is MobileE2EEV2Hello['capabilities'] {
  if (!isRecord(value)) {
    return false
  }
  const hasCiphers = 'ciphers' in value
  const hasKems = 'kems' in value
  return (
    isExactRecord(value, [
      'framing',
      'payloadKinds',
      ...(hasCiphers ? ['ciphers'] : []),
      ...(hasKems ? ['kems'] : [])
    ]) &&
    Array.isArray(value.framing) &&
    value.framing.length === 1 &&
    value.framing[0] === 2 &&
    isTextBinaryPayloadKinds(value.payloadKinds) &&
    (!hasCiphers || hasValidCiphers(value.ciphers)) &&
    (!hasKems || hasValidKems(value.kems))
  )
}

function hasMatchingSelection(
  capabilities: MobileE2EEV2Hello['capabilities'],
  value: unknown
): boolean {
  const hasCiphers = capabilities.ciphers !== undefined
  // An offered KEM must be selected: a responder that parses kems always supports it.
  const hasKem = capabilities.kems !== undefined
  return (
    isExactRecord(value, [
      'framing',
      'payloadKinds',
      ...(hasCiphers ? ['cipher'] : []),
      ...(hasKem ? ['kem'] : [])
    ]) &&
    value.framing === 2 &&
    isTextBinaryPayloadKinds(value.payloadKinds) &&
    (!hasCiphers ||
      (isValidCipher(value.cipher) && capabilities.ciphers!.includes(value.cipher))) &&
    (!hasKem || (isValidKem(value.kem) && capabilities.kems!.includes(value.kem)))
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
