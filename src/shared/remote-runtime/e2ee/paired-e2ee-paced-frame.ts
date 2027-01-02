import type { WsOutboundQueuePriority } from '../../network/websocket/ws-outbound-priority-lanes'
import { REMOTE_RUNTIME_MAX_OUTBOUND_BINARY_FRAME_BYTES } from '../remote-runtime-memory-limits'

/**
 * A client declaring this reads one host frame in parts and answers each part with a receipt. Parts
 * let urgent frames pass a large one and show the client that a slow link still moves; receipts tell
 * the host how fast the link delivers, which its own socket buffer can't.
 * Part: kind, flags, little-endian uint32 receipt number, payload. Receipt: kind, receipt number.
 */
export const PACED_FRAMES_CLIENT_CAPABILITY = 'transport.paced-frames.v1' as const

// Clear of every other binary frame's leading byte: compressed (0x7a), terminal (0x74), bundle pack (0x70),
// tunnel (0x6e), channel (0x6d), lane (0x6c), image (0x6a), download copy (0x64) and screencast (0x62).
const PART_KIND = 0x76
const RECEIPT_KIND = 0x77
const PART_HEADER_BYTES = 6
const RECEIPT_BYTES = 5
// A full frame in the host's smallest parts is half this. Each part held costs hundreds of bytes however small.
const MAX_PARTS_PER_FRAME = 8_192
const FLAG_FINAL = 1
const FLAG_TEXT = 2
const FLAG_BULK = 4

export type PacedLane = Exclude<WsOutboundQueuePriority, 'high'>
type PayloadKind = 'text' | 'binary'

export function encodePacedPart(args: {
  receipt: number
  lane: PacedLane
  payloadKind: PayloadKind
  final: boolean
  bytes: Uint8Array
}): Uint8Array {
  const frame = new Uint8Array(PART_HEADER_BYTES + args.bytes.byteLength)
  const view = new DataView(frame.buffer)
  view.setUint8(0, PART_KIND)
  view.setUint8(
    1,
    (args.final ? FLAG_FINAL : 0) |
      (args.payloadKind === 'text' ? FLAG_TEXT : 0) |
      (args.lane === 'bulk' ? FLAG_BULK : 0)
  )
  view.setUint32(2, args.receipt, true)
  frame.set(args.bytes, PART_HEADER_BYTES)
  return frame
}

export function encodePacedReceipt(receipt: number): Uint8Array {
  const frame = new Uint8Array(RECEIPT_BYTES)
  const view = new DataView(frame.buffer)
  view.setUint8(0, RECEIPT_KIND)
  view.setUint32(1, receipt, true)
  return frame
}

export function readPacedReceipt(frame: Uint8Array): number | null {
  return frame.byteLength === RECEIPT_BYTES && frame[0] === RECEIPT_KIND
    ? new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getUint32(1, true)
    : null
}

type PacedPart = {
  receipt: number
  lane: PacedLane
  /** The whole frame, once its final part is here. */
  complete: { kind: PayloadKind; bytes: Uint8Array } | null
}

/** Joins parts back into frames: each lane sends one frame at a time, and lanes interleave. */
export class PacedFrameAssembler {
  private readonly open = new Map<PacedLane, { parts: Uint8Array[]; byteLength: number }>()

  /** Null for any other binary frame, so callers pass it through unchanged. */
  accept(frame: Uint8Array): PacedPart | null {
    if (frame.byteLength < PART_HEADER_BYTES || frame[0] !== PART_KIND) {
      return null
    }
    const flags = frame[1]!
    const lane: PacedLane = flags & FLAG_BULK ? 'bulk' : 'normal'
    const pending = this.open.get(lane) ?? { parts: [], byteLength: 0 }
    const bytes = frame.subarray(PART_HEADER_BYTES)
    if (bytes.byteLength === 0 && !(flags & FLAG_FINAL)) {
      // The byte limit below would never stop these.
      throw new Error('Paced frame part is empty')
    }
    pending.parts.push(bytes)
    pending.byteLength += bytes.byteLength
    if (pending.parts.length > MAX_PARTS_PER_FRAME) {
      throw new Error('Paced frame has too many parts')
    }
    if (pending.byteLength > REMOTE_RUNTIME_MAX_OUTBOUND_BINARY_FRAME_BYTES) {
      throw new Error('Paced frame exceeds the host frame limit')
    }
    const receipt = new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getUint32(
      2,
      true
    )
    if (!(flags & FLAG_FINAL)) {
      this.open.set(lane, pending)
      return { receipt, lane, complete: null }
    }
    this.open.delete(lane)
    return {
      receipt,
      lane,
      complete: { kind: flags & FLAG_TEXT ? 'text' : 'binary', bytes: joinParts(pending) }
    }
  }

  reset(): void {
    this.open.clear()
  }
}

function joinParts(pending: { parts: Uint8Array[]; byteLength: number }): Uint8Array {
  if (pending.parts.length === 1) {
    return pending.parts[0]!
  }
  const whole = new Uint8Array(pending.byteLength)
  let offset = 0
  for (const part of pending.parts) {
    whole.set(part, offset)
    offset += part.byteLength
  }
  return whole
}
