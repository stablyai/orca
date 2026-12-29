/**
 * Link lanes: several sign-ins to one host on one Relay link.
 *
 * Each agent shared from a computer has a device key and grant of its own, and that computer accepts
 * few Relay connections. A lane carries what a second connection's socket would have: its own E2EE
 * handshake, key auth and sealed frames, inside the first connection's binary frames. The host treats
 * every lane as a socket of its own, so one share never acts with another's access. Used only when
 * the host lists the capability.
 */
export const RELAY_LINK_LANES_CAPABILITY = 'relay.link-lanes.v1' as const

// Clear of the leading bytes of compressed (0x7a), terminal (0x74), channel (0x6d), download copy
// (0x64) and screencast (0x62) frames.
const LANE_KIND = 0x6c
const LANE_VERSION = 1
const LANE_HEADER_BYTES = 8
const FLAG_MORE = 1

// Below the 1 MiB a host's Relay socket takes, and small enough that one lane can't hold up another.
// Only a message's end may be shorter: tiny pieces would cost far more memory than they carry.
const LANE_FRAGMENT_BYTES = 64 * 1024
export const MAX_LANES_PER_LINK = 64
/** With 1013: the host takes no more lanes at all, unlike a full link or one lane's overflow. */
export const LINK_LANES_OFF_REASON = 'Lanes off'

export enum LaneOpcode {
  Open = 1,
  Text = 2,
  Binary = 3,
  /** Payload: a 2-byte close code and its UTF-8 reason, as a socket's close frame. */
  Close = 4
}

export type LaneFrame = {
  opcode: LaneOpcode
  lane: number
  more: boolean
  payload: Uint8Array<ArrayBufferLike>
}

const EMPTY = new Uint8Array()
const ENCODER = new TextEncoder()

/** Whether bytes lead like a lane frame, well-formed or not. */
export function isLaneKind(bytes: Uint8Array<ArrayBufferLike>): boolean {
  return bytes[0] === LANE_KIND
}

function encodeFrame(frame: LaneFrame): Uint8Array {
  const out = new Uint8Array(LANE_HEADER_BYTES + frame.payload.byteLength)
  const view = new DataView(out.buffer)
  view.setUint8(0, LANE_KIND)
  view.setUint8(1, LANE_VERSION)
  view.setUint8(2, frame.opcode)
  view.setUint8(3, frame.more ? FLAG_MORE : 0)
  view.setUint32(4, frame.lane, true)
  out.set(frame.payload, LANE_HEADER_BYTES)
  return out
}

export function encodeLaneOpen(lane: number): Uint8Array {
  return encodeFrame({ opcode: LaneOpcode.Open, lane, more: false, payload: EMPTY })
}

export function encodeLaneClose(lane: number, code: number, reason: string): Uint8Array {
  const text = ENCODER.encode(reason)
  const payload = new Uint8Array(2 + text.byteLength)
  new DataView(payload.buffer).setUint16(0, code, true)
  payload.set(text, 2)
  return encodeFrame({ opcode: LaneOpcode.Close, lane, more: false, payload })
}

/** One socket message as lane frames, split so no frame is more than the link takes. */
export function encodeLaneMessage(
  lane: number,
  message: string | Uint8Array<ArrayBufferLike>
): Uint8Array[] {
  const opcode = typeof message === 'string' ? LaneOpcode.Text : LaneOpcode.Binary
  const bytes = typeof message === 'string' ? ENCODER.encode(message) : message
  const frames: Uint8Array[] = []
  let offset = 0
  do {
    const payload = bytes.subarray(offset, offset + LANE_FRAGMENT_BYTES)
    offset += payload.byteLength
    frames.push(encodeFrame({ opcode, lane, more: offset < bytes.byteLength, payload }))
  } while (offset < bytes.byteLength)
  return frames
}

/** Null for anything that isn't a well-formed lane frame. The payload is a view, not a copy. */
export function decodeLaneFrame(bytes: Uint8Array<ArrayBufferLike>): LaneFrame | null {
  if (
    bytes.byteLength < LANE_HEADER_BYTES ||
    bytes[0] !== LANE_KIND ||
    bytes[1] !== LANE_VERSION ||
    (bytes[3] !== 0 && bytes[3] !== FLAG_MORE)
  ) {
    return null
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const opcode = view.getUint8(2)
  const lane = view.getUint32(4, true)
  if (opcode < LaneOpcode.Open || opcode > LaneOpcode.Close || lane === 0) {
    return null
  }
  return {
    opcode,
    lane,
    more: bytes[3] === FLAG_MORE,
    payload: bytes.subarray(LANE_HEADER_BYTES)
  }
}

export function readLaneClose(payload: Uint8Array<ArrayBufferLike>): {
  code: number
  reason: string
} {
  if (payload.byteLength < 2) {
    return { code: 1005, reason: '' }
  }
  const view = new DataView(payload.buffer, payload.byteOffset, payload.byteLength)
  return { code: view.getUint16(0, true), reason: new TextDecoder().decode(payload.subarray(2)) }
}

/** Joins a lane's split messages, never holding more than a socket would accept as one message. */
export class LaneMessageAssembler {
  private parts: Uint8Array[] = []
  private held = 0
  private opcode: LaneOpcode | null = null

  /** The whole message; `pending` while more is to come; `invalid`: the lane must close. */
  add(
    frame: LaneFrame,
    maxMessageBytes: number
  ): { kind: 'message'; message: string | Uint8Array } | { kind: 'pending' } | { kind: 'invalid' } {
    this.held += frame.payload.byteLength
    if (
      this.held > maxMessageBytes ||
      (frame.more && frame.payload.byteLength < LANE_FRAGMENT_BYTES) ||
      (this.opcode ?? frame.opcode) !== frame.opcode
    ) {
      this.reset()
      return { kind: 'invalid' }
    }
    // Copied: the payload is a view of a frame its link may reuse.
    this.parts.push(frame.payload.slice())
    this.opcode = frame.opcode
    if (frame.more) {
      return { kind: 'pending' }
    }
    const bytes = this.parts.length === 1 ? this.parts[0]! : this.join()
    this.reset()
    return {
      kind: 'message',
      message: frame.opcode === LaneOpcode.Text ? new TextDecoder().decode(bytes) : bytes
    }
  }

  private join(): Uint8Array {
    const out = new Uint8Array(this.held)
    let offset = 0
    for (const part of this.parts) {
      out.set(part, offset)
      offset += part.byteLength
    }
    return out
  }

  private reset(): void {
    this.parts = []
    this.held = 0
    this.opcode = null
  }
}
