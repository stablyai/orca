import type { LibprocProcessRow, LibprocQuery } from './libproc-addon'

export const PROTO_VERSION = 1
export const HEADER_BYTES = 6
export const MAX_REQ_PAYLOAD = 64 * 1024
export const MAX_RESP_PAYLOAD = 32 * 1024 * 1024

export const OP_READ_TABLE = 1
export const OP_READ_CWD = 2
export const OP_READ_PATH = 3
export const OP_PING = 4
export const OP_READ_ARGV = 5

export const STATUS_OK = 0
export const STATUS_NOT_FOUND = 1
export const STATUS_ERROR = 2

const QFLAG_INCLUDE_COMMAND = 0x01
const QFLAG_SELECT_PIDS = 0x02
const QFLAG_SELECT_TTY = 0x04

const RFLAG_SESSION_LEADER = 0x01
const RFLAG_HAS_COMMAND = 0x02
const RFLAG_COMMAND_INCOMPLETE = 0x04

const ROW_FIXED_BYTES = 44

export type ProcessQueryErrorKind = 'unavailable' | 'stalled' | 'error'

export class ProcessQueryError extends Error {
  readonly kind: ProcessQueryErrorKind
  readonly atOrphanCap: boolean

  constructor(
    kind: ProcessQueryErrorKind,
    message: string,
    options?: ErrorOptions & { atOrphanCap?: boolean }
  ) {
    super(message, options)
    this.name = 'ProcessQueryError'
    this.kind = kind
    this.atOrphanCap = options?.atOrphanCap === true
  }
}

export function isProcessQueryError(error: unknown): error is ProcessQueryError {
  return error instanceof ProcessQueryError
}

export function isProcessQueryStalledError(error: unknown): boolean {
  return error instanceof ProcessQueryError && error.kind === 'stalled'
}

export function isProcessQueryUnavailableError(error: unknown): boolean {
  return error instanceof ProcessQueryError && error.kind === 'unavailable'
}

function buildFrame(op: number, reqId: number, body: Buffer): Buffer {
  const payloadLen = HEADER_BYTES + body.length
  if (payloadLen > MAX_REQ_PAYLOAD) {
    throw new ProcessQueryError(
      'error',
      `process-query request payload (${payloadLen} bytes) exceeds ${MAX_REQ_PAYLOAD}-byte limit`
    )
  }
  const frame = Buffer.allocUnsafe(4 + payloadLen)
  frame.writeUInt32BE(payloadLen, 0)
  frame[4] = PROTO_VERSION
  frame[5] = op
  frame.writeUInt32BE(reqId >>> 0, 6)
  body.copy(frame, 10)
  return frame
}

export function encodePingRequest(reqId: number): Buffer {
  return buildFrame(OP_PING, reqId, Buffer.alloc(0))
}

export function encodeReadPathRequest(
  reqId: number,
  op: typeof OP_READ_CWD | typeof OP_READ_PATH | typeof OP_READ_ARGV,
  pid: number
): Buffer {
  if (!Number.isInteger(pid) || pid <= 0 || pid > 0x7fffffff) {
    throw new TypeError(`process-query: invalid pid ${pid}`)
  }
  const body = Buffer.allocUnsafe(4)
  body.writeInt32BE(pid, 0)
  return buildFrame(op, reqId, body)
}

export function encodeReadArgvRequest(reqId: number, pid: number): Buffer {
  return encodeReadPathRequest(reqId, OP_READ_ARGV, pid)
}

export function encodeReadTableRequest(reqId: number, query: LibprocQuery): Buffer {
  const selectPids = query.pids !== undefined
  const selectTty = query.tty !== undefined
  if (selectPids && selectTty) {
    throw new TypeError('readProcessTable: pids and tty are exclusive')
  }
  let flags = query.command ? QFLAG_INCLUDE_COMMAND : 0
  if (selectPids) {
    flags |= QFLAG_SELECT_PIDS
  } else if (selectTty) {
    flags |= QFLAG_SELECT_TTY
  }

  const ctypeBuf = Buffer.from(query.ctype ?? 'C', 'utf8')
  if (ctypeBuf.length > 256) {
    throw new TypeError('readProcessTable: ctype exceeds 256 bytes')
  }

  let selectorBuf: Buffer
  if (selectPids && query.pids) {
    const uniquePids: number[] = []
    const seen = new Set<number>()
    for (const pid of query.pids) {
      if (!Number.isInteger(pid) || pid < 1 || pid > 0x7fffffff) {
        throw new TypeError('readProcessTable: pids must be positive integers')
      }
      if (!seen.has(pid)) {
        seen.add(pid)
        uniquePids.push(pid)
      }
    }
    selectorBuf = Buffer.allocUnsafe(4 + uniquePids.length * 4)
    selectorBuf.writeUInt32BE(uniquePids.length, 0)
    for (let i = 0; i < uniquePids.length; i += 1) {
      selectorBuf.writeInt32BE(uniquePids[i], 4 + i * 4)
    }
  } else if (selectTty && query.tty !== undefined) {
    const ttyBuf = Buffer.from(query.tty, 'utf8')
    if (ttyBuf.length > 256) {
      throw new TypeError('readProcessTable: tty exceeds 256 bytes')
    }
    selectorBuf = Buffer.allocUnsafe(2 + ttyBuf.length)
    selectorBuf.writeUInt16BE(ttyBuf.length, 0)
    ttyBuf.copy(selectorBuf, 2)
  } else {
    selectorBuf = Buffer.alloc(0)
  }

  const body = Buffer.allocUnsafe(1 + 2 + ctypeBuf.length + selectorBuf.length)
  body[0] = flags
  body.writeUInt16BE(ctypeBuf.length, 1)
  ctypeBuf.copy(body, 3)
  selectorBuf.copy(body, 3 + ctypeBuf.length)
  return buildFrame(OP_READ_TABLE, reqId, body)
}

export type DecodedResponseFrame = {
  version: number
  status: number
  reqId: number
  body: Buffer
}

export function decodeResponseFrame(payload: Buffer): DecodedResponseFrame {
  if (payload.length < HEADER_BYTES) {
    throw new ProcessQueryError('error', 'Truncated process-query response header')
  }
  const version = payload[0]
  if (version !== PROTO_VERSION) {
    throw new ProcessQueryError('error', `Unsupported process-query protocol version ${version}`)
  }
  return {
    version,
    status: payload[1],
    reqId: payload.readUInt32BE(2),
    body: payload.subarray(HEADER_BYTES)
  }
}

export function decodePingBody(body: Buffer): number {
  if (body.length !== 4) {
    throw new ProcessQueryError('error', 'Invalid process-query ping response')
  }
  return body.readUInt32BE(0)
}

export function decodePathBody(body: Buffer): string {
  if (body.length < 4) {
    throw new ProcessQueryError('error', 'Truncated process-query path response')
  }
  const len = body.readUInt32BE(0)
  if (4 + len !== body.length) {
    throw new ProcessQueryError('error', 'Malformed process-query path response length')
  }
  return body.subarray(4, 4 + len).toString('utf8')
}

export function decodeArgvBody(body: Buffer): readonly string[] {
  const len = body.length >= 4 ? body.readUInt32BE(0) : -1
  if (len < 2 || 4 + len !== body.length || body.at(-1) !== 0) {
    throw new ProcessQueryError('error', 'Malformed process-query argv response')
  }
  const argv: string[] = []
  let start = 4
  for (let i = 4; i < body.length; i += 1) {
    if (body[i] !== 0) {
      continue
    }
    argv.push(body.subarray(start, i).toString('utf8'))
    start = i + 1
  }
  if (start !== body.length || (argv[0] ?? '').length === 0) {
    throw new ProcessQueryError('error', 'Malformed process-query argv response')
  }
  return argv
}

export function decodeTableBody(body: Buffer): LibprocProcessRow[] {
  if (body.length < 4) {
    throw new ProcessQueryError('error', 'Truncated process-query table response')
  }
  const rowCount = body.readUInt32BE(0)
  let pos = 4
  const rows: LibprocProcessRow[] = []
  for (let i = 0; i < rowCount; i += 1) {
    if (pos + ROW_FIXED_BYTES + 2 > body.length) {
      throw new ProcessQueryError('error', 'Truncated process-query row header')
    }
    const pid = body.readInt32BE(pos)
    const ppid = body.readInt32BE(pos + 4)
    const pgid = body.readInt32BE(pos + 8)
    const tpgid = body.readInt32BE(pos + 12)
    const tdev = body.readInt32BE(pos + 16)
    const status = body[pos + 20]
    const nice = body.readInt8(pos + 21)
    const rowFlags = body[pos + 22]
    const flags = body.readUInt32BE(pos + 24)
    const uid = body.readUInt32BE(pos + 28)
    const startSec = Number(body.readBigInt64BE(pos + 32))
    const startUsec = body.readInt32BE(pos + 40)
    pos += ROW_FIXED_BYTES

    const commLen = body.readUInt16BE(pos)
    pos += 2
    if (pos + commLen > body.length) {
      throw new ProcessQueryError('error', 'Truncated process-query comm field')
    }
    const comm = body.subarray(pos, pos + commLen).toString('utf8')
    pos += commLen

    const row: LibprocProcessRow = {
      pid,
      ppid,
      pgid,
      tpgid,
      tdev,
      status,
      flags,
      nice,
      uid,
      sessionLeader: (rowFlags & RFLAG_SESSION_LEADER) !== 0,
      startSec,
      startUsec,
      comm
    }

    if ((rowFlags & RFLAG_HAS_COMMAND) !== 0) {
      if (pos + 4 > body.length) {
        throw new ProcessQueryError('error', 'Truncated process-query command length')
      }
      const cmdLen = body.readUInt32BE(pos)
      pos += 4
      if (pos + cmdLen > body.length) {
        throw new ProcessQueryError('error', 'Truncated process-query command field')
      }
      row.command = body.subarray(pos, pos + cmdLen).toString('utf8')
      row.commandIncomplete = (rowFlags & RFLAG_COMMAND_INCOMPLETE) !== 0
      pos += cmdLen
    }

    rows.push(row)
  }
  if (pos !== body.length) {
    throw new ProcessQueryError('error', 'Trailing bytes in process-query table response')
  }
  return rows
}

/** Stateful length-prefixed frame reader for stdout chunks. */
export function createFrameReader(): {
  push: (chunk: Buffer) => DecodedResponseFrame[]
} {
  let chunks: Buffer[] = []
  let buffered = 0
  let expectedLen: number | null = null

  return {
    push: (chunk: Buffer): DecodedResponseFrame[] => {
      chunks.push(chunk)
      buffered += chunk.length
      const frames: DecodedResponseFrame[] = []
      for (;;) {
        if (expectedLen === null) {
          if (buffered < 4) {
            return frames
          }
          const combined = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks)
          const payloadLen = combined.readUInt32BE(0)
          if (payloadLen < HEADER_BYTES || payloadLen > MAX_RESP_PAYLOAD) {
            throw new ProcessQueryError('error', `Invalid process-query frame length ${payloadLen}`)
          }
          expectedLen = payloadLen
          const rest = combined.subarray(4)
          chunks = rest.length > 0 ? [rest] : []
          buffered = rest.length
        }
        if (buffered < expectedLen) {
          return frames
        }
        const combined = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks)
        const payload = combined.subarray(0, expectedLen)
        const rest = combined.subarray(expectedLen)
        chunks = rest.length > 0 ? [rest] : []
        buffered = rest.length
        expectedLen = null
        frames.push(decodeResponseFrame(payload))
      }
    }
  }
}
