import { describe, expect, it } from 'vitest'
import {
  decodeLaneFrame,
  encodeLaneClose,
  encodeLaneMessage,
  encodeLaneOpen,
  LaneMessageAssembler,
  LaneOpcode,
  readLaneClose
} from './relay-link-lanes'

const KIB = 1024

describe('relay link lanes', () => {
  it('writes the frames other versions read', () => {
    expect([...encodeLaneOpen(7)]).toEqual([0x6c, 1, 1, 0, 7, 0, 0, 0])
    expect([...encodeLaneMessage(258, 'hi')[0]!]).toEqual([0x6c, 1, 2, 0, 2, 1, 0, 0, 0x68, 0x69])
    expect([...encodeLaneClose(1, 4001, 'no')]).toEqual([
      0x6c, 1, 4, 0, 1, 0, 0, 0, 0xa1, 0x0f, 0x6e, 0x6f
    ])
    expect(readLaneClose(decodeLaneFrame(encodeLaneClose(1, 4001, 'no'))!.payload)).toEqual({
      code: 4001,
      reason: 'no'
    })
  })

  it('splits a message larger than a frame, and joins it again', () => {
    const message = Uint8Array.from({ length: 150 * KIB }, (_, at) => at % 251)
    const frames = encodeLaneMessage(3, message).map((frame) => decodeLaneFrame(frame)!)
    expect(frames.map(({ more, payload }) => [more, payload.byteLength])).toEqual([
      [true, 64 * KIB],
      [true, 64 * KIB],
      [false, 22 * KIB]
    ])
    const lane = new LaneMessageAssembler()
    expect(lane.add(frames[0]!, 150 * KIB)).toEqual({ kind: 'pending' })
    expect(lane.add(frames[1]!, 150 * KIB)).toEqual({ kind: 'pending' })
    expect(lane.add(frames[2]!, 150 * KIB)).toEqual({ kind: 'message', message })
  })

  it('keeps an empty message, and tells text from bytes', () => {
    const lane = new LaneMessageAssembler()
    const read = (message: string | Uint8Array) =>
      lane.add(decodeLaneFrame(encodeLaneMessage(1, message)[0]!)!, 10)
    expect(read('')).toEqual({ kind: 'message', message: '' })
    expect(read(new Uint8Array())).toEqual({ kind: 'message', message: new Uint8Array() })
  })

  it('refuses a message past its limit, in small or empty pieces, or that changes kind midway', () => {
    const part = (opcode: LaneOpcode, bytes: number, more: boolean) => ({
      opcode,
      lane: 1,
      more,
      payload: new Uint8Array(bytes)
    })
    const lane = new LaneMessageAssembler()
    const add = (...frame: Parameters<typeof part>) => lane.add(part(...frame), 100 * KIB).kind
    expect(add(LaneOpcode.Binary, 64 * KIB, true)).toBe('pending')
    expect(add(LaneOpcode.Binary, 37 * KIB, false)).toBe('invalid')
    expect(add(LaneOpcode.Binary, 64 * KIB, true)).toBe('pending')
    expect(add(LaneOpcode.Text, 1, false)).toBe('invalid')
    expect(add(LaneOpcode.Binary, 64 * KIB - 1, true)).toBe('invalid')
    expect(add(LaneOpcode.Binary, 0, true)).toBe('invalid')
  })

  it.each([
    ['too short', [0x6c, 1, 1, 0, 1, 0, 0]],
    ['another kind', [0x74, 1, 1, 0, 1, 0, 0, 0]],
    ['another version', [0x6c, 2, 1, 0, 1, 0, 0, 0]],
    ['an unknown opcode', [0x6c, 1, 5, 0, 1, 0, 0, 0]],
    ['an unknown flag', [0x6c, 1, 2, 2, 1, 0, 0, 0]],
    ['lane zero', [0x6c, 1, 1, 0, 0, 0, 0, 0]]
  ])('refuses %s', (_name, bytes) => {
    expect(decodeLaneFrame(Uint8Array.from(bytes))).toBeNull()
  })
})
