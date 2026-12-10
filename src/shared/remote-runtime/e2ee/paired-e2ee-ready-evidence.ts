import type {
  PairedE2EEClientHandshakeArgs,
  PairedE2EEFraming
} from './paired-e2ee-client-handshake'
import { MOBILE_E2EE_V2_PROTOCOL } from './mobile-e2ee-v2-contract'

/** A ready is a few hundred characters; a frame past this is measured, never parsed. */
const MAX_DESCRIBED_FRAME_LENGTH = 16 * 1024
const MAX_VERSION = 1_000
// Allowlists: no peer text survives but these names and values; anything else reads `other`.
const KNOWN_FIELDS = new Set([
  'type',
  'v',
  'desktopPublicKeyB64',
  'clientNonceB64',
  'desktopNonceB64',
  'selection',
  'context',
  'capabilities',
  'publicKeyB64',
  'error',
  'code',
  'message',
  'reason'
])
const KNOWN_TYPES = ['e2ee_hello', 'e2ee_ready', 'e2ee_auth', 'e2ee_authenticated', 'e2ee_error']
const KNOWN_PROTOCOLS = [MOBILE_E2EE_V2_PROTOCOL]
const KNOWN_TRANSPORTS = ['direct', 'relay']
const KNOWN_CIPHERS = ['xsalsa20-poly1305', 'aes-256-gcm']

/**
 * What a refused E2EE ready said about its sender, to tell a protocol or version mismatch from a
 * re-keyed or foreign host. Only its shape and allowlisted names and values are kept: never its
 * keys, nonces, relay host id, payload or the frame itself.
 */
export type PairedE2EEReadyPeerEvidence = {
  /** The framing this client spoke. */
  framing: PairedE2EEFraming
  frameKind: 'text' | 'binary'
  /** Characters of a text frame, bytes of a binary one. */
  frameLength: number
  shape: 'object' | 'other_json' | 'unparseable' | 'oversized' | 'binary'
  type?: string
  version?: number | 'other'
  protocol?: string
  transport?: string
  selectedFraming?: number | 'other'
  cipher?: string
  /** Whether the ready's desktop key is the one this client pinned; absent when it names none. */
  hostKeyMatches?: boolean
  /** Its known top-level field names; any other is only counted. */
  fieldNames?: string[]
  otherFieldCount?: number
}

type DescribeArgs = Pick<
  PairedE2EEClientHandshakeArgs,
  'framing' | 'hostPublicKeyB64' | 'parseJson'
>

export function readyFrameDescriber(
  args: DescribeArgs
): (frame: string) => PairedE2EEReadyPeerEvidence {
  return (frame) => describeReadyText(frame, args)
}

export function binaryReadyFrameEvidence(
  framing: PairedE2EEFraming,
  frame: Uint8Array<ArrayBufferLike>
): PairedE2EEReadyPeerEvidence {
  return { framing, frameKind: 'binary', frameLength: frame.byteLength, shape: 'binary' }
}

/** The evidence a ready error carries in its data, if it carries any. */
export function readyPeerEvidenceOf(data: unknown): PairedE2EEReadyPeerEvidence | undefined {
  const evidence = isRecord(data) ? data.peerHandshake : undefined
  return isReadyPeerEvidence(evidence) ? evidence : undefined
}

function describeReadyText(frame: string, args: DescribeArgs): PairedE2EEReadyPeerEvidence {
  const base = { framing: args.framing, frameKind: 'text', frameLength: frame.length } as const
  if (frame.length > MAX_DESCRIBED_FRAME_LENGTH) {
    return { ...base, shape: 'oversized' }
  }
  let ready: unknown
  try {
    ready = (args.parseJson ?? JSON.parse)(frame)
  } catch {
    return { ...base, shape: 'unparseable' }
  }
  if (!isRecord(ready) || Array.isArray(ready)) {
    return { ...base, shape: 'other_json' }
  }
  const selection = isRecord(ready.selection) ? ready.selection : {}
  const context = isRecord(ready.context) ? ready.context : {}
  const names = Object.keys(ready)
  const fieldNames = names.filter((name) => KNOWN_FIELDS.has(name)).sort()
  // Absent fields stay undefined, which the log and trace serializers drop.
  return {
    ...base,
    shape: 'object',
    type: known(ready.type, KNOWN_TYPES),
    version: version(ready.v),
    protocol: known(context.protocol, KNOWN_PROTOCOLS),
    transport: known(context.transport, KNOWN_TRANSPORTS),
    selectedFraming: version(selection.framing),
    cipher: known(selection.cipher, KNOWN_CIPHERS),
    hostKeyMatches:
      typeof ready.desktopPublicKeyB64 === 'string'
        ? ready.desktopPublicKeyB64 === args.hostPublicKeyB64
        : undefined,
    fieldNames,
    otherFieldCount: names.length > fieldNames.length ? names.length - fieldNames.length : undefined
  }
}

function known(value: unknown, allowed: readonly string[]): string | undefined {
  if (value === undefined) {
    return undefined
  }
  return typeof value === 'string' && allowed.includes(value) ? value : 'other'
}

function version(value: unknown): number | 'other' | undefined {
  if (value === undefined) {
    return undefined
  }
  return Number.isInteger(value) && Math.abs(Number(value)) <= MAX_VERSION ? Number(value) : 'other'
}

function isReadyPeerEvidence(value: unknown): value is PairedE2EEReadyPeerEvidence {
  return (
    isRecord(value) &&
    typeof value.framing === 'string' &&
    typeof value.frameKind === 'string' &&
    typeof value.frameLength === 'number' &&
    typeof value.shape === 'string'
  )
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
