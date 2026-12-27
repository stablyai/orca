import { rmSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import {
  OP_PING,
  OP_READ_ARGV,
  OP_READ_CWD,
  OP_READ_PATH,
  OP_READ_TABLE,
  PROTO_VERSION,
  STATUS_OK,
  createFrameReader,
  decodeArgvBody,
  decodePathBody,
  decodePingBody,
  decodeResponseFrame,
  decodeTableBody,
  encodePingRequest,
  encodeReadArgvRequest,
  encodeReadPathRequest,
  encodeReadTableRequest
} from './process-query-protocol'

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      rmSync(dir, { recursive: true, force: true })
    }
  }
})

describe('process-query binary protocol codec', () => {
  it('encodes requests with v1 framing and rejects exclusive/invalid selectors', () => {
    const ping = encodePingRequest(42)
    expect(ping.readUInt32BE(0)).toBe(6)
    expect(ping[4]).toBe(PROTO_VERSION)
    expect(ping[5]).toBe(OP_PING)
    expect(ping.readUInt32BE(6)).toBe(42)

    const cwdReq = encodeReadPathRequest(7, OP_READ_CWD, 1234)
    expect(cwdReq[5]).toBe(OP_READ_CWD)
    expect(cwdReq.readInt32BE(10)).toBe(1234)

    const pathReq = encodeReadPathRequest(8, OP_READ_PATH, 5678)
    expect(pathReq[5]).toBe(OP_READ_PATH)
    expect(pathReq.readInt32BE(10)).toBe(5678)

    const tableReq = encodeReadTableRequest(9, { command: true, pids: [10, 10, 20], ctype: 'C' })
    expect(tableReq[5]).toBe(OP_READ_TABLE)
    // Deduplicates pids: 2 unique pids (10, 20)
    expect(tableReq.readUInt32BE(14)).toBe(2)

    expect(() => encodeReadTableRequest(10, { command: false, pids: [1], tty: 's001' })).toThrow(
      /exclusive/
    )
    expect(() => encodeReadTableRequest(11, { command: false, pids: [0] })).toThrow(
      /positive integers/
    )
    expect(() => encodeReadPathRequest(12, OP_READ_CWD, -1)).toThrow(/invalid pid/)
    const tooManyPids = Array.from({ length: 16_384 }, (_, idx) => idx + 1)
    expect(() => encodeReadTableRequest(13, { command: false, pids: tooManyPids })).toThrow(
      /exceeds/
    )
  })

  it('parses chunked frames and rejects malformed payloads', () => {
    const body = Buffer.alloc(4)
    body.writeUInt32BE(648, 0)
    const frame = Buffer.alloc(14)
    frame.writeUInt32BE(10, 0)
    frame[4] = PROTO_VERSION
    frame[5] = STATUS_OK
    frame.writeUInt32BE(99, 6)
    body.copy(frame, 10)

    const reader = createFrameReader()
    expect(reader.push(frame.subarray(0, 3))).toEqual([])
    expect(reader.push(frame.subarray(3, 8))).toEqual([])
    const decoded = reader.push(frame.subarray(8))
    expect(decoded).toHaveLength(1)
    expect(decoded[0].reqId).toBe(99)
    expect(decodePingBody(decoded[0].body)).toBe(648)

    expect(() => decodeResponseFrame(Buffer.from([2, 0, 0, 0, 0, 1]))).toThrow(/protocol version/)
    expect(() => decodePathBody(Buffer.from([0, 0, 0, 99, 65]))).toThrow(/Malformed/)
    expect(() => decodeTableBody(Buffer.from([0, 0, 0, 1, 0]))).toThrow(/Truncated/)
  })

  it('encodes exact-argv requests and decodes only NUL-terminated argv bytes', () => {
    const argvReq = encodeReadArgvRequest(21, 4242)
    expect(argvReq[5]).toBe(OP_READ_ARGV)
    expect(argvReq.readInt32BE(10)).toBe(4242)
    expect(() => encodeReadArgvRequest(22, 0)).toThrow(/invalid pid/)

    const argvBytes = Buffer.from('node\0/tmp/a b\0\0')
    const header = Buffer.alloc(4)
    header.writeUInt32BE(argvBytes.length, 0)
    expect(decodeArgvBody(Buffer.concat([header, argvBytes]))).toEqual(['node', '/tmp/a b', ''])

    expect(() => decodeArgvBody(Buffer.from([0, 0, 0, 2, 65, 0, 66]))).toThrow(/Malformed/)
    expect(() => decodeArgvBody(Buffer.from([0, 0, 0, 2, 65, 66]))).toThrow(/Malformed/)
    expect(() => decodeArgvBody(Buffer.from([0, 0, 0, 2, 0, 0]))).toThrow(/Malformed/)
    expect(() => decodeArgvBody(Buffer.from([0, 0]))).toThrow(/Malformed/)
  })
})
