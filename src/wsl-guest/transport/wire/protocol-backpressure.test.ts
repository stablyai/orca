import { describe, expect, it, vi } from 'vitest'
import { FrameDecoder } from './relay-frame-decoder'
import { FrameDecoderContinuationError } from '#shared/remote-runtime/relay/relay-frame-decoder-contract'
import {
  FRAME_DECODER_MAX_FRAMES_PER_TURN,
  HEADER_LENGTH,
  MAX_MESSAGE_SIZE
} from '#shared/remote-runtime/relay/relay-frame-decoder'
import { RelayDispatcher } from '../publication/dispatcher'
import { MessageType, encodeFrame } from './protocol'

function createScheduler(): {
  schedule: (callback: () => void) => number
  cancel: (handle: unknown) => void
  runNext: () => void
  pending: () => number
} {
  let nextHandle = 1
  const callbacks = new Map<number, () => void>()
  return {
    schedule: (callback) => {
      const handle = nextHandle++
      callbacks.set(handle, callback)
      return handle
    },
    cancel: (handle) => callbacks.delete(handle as number),
    runNext: () => {
      const entry = callbacks.entries().next().value as [number, () => void] | undefined
      if (!entry) {
        throw new Error('No decoder continuation scheduled')
      }
      callbacks.delete(entry[0])
      entry[1]()
    },
    pending: () => callbacks.size
  }
}

function frame(id: number, payload = `${id}`): Buffer {
  return encodeFrame(MessageType.Regular, id, 0, Buffer.from(payload))
}

describe('relay FrameDecoder bounded turns', () => {
  it('retains at most one maximum frame plus one MiB of partial input', () => {
    const maximumFrame = encodeFrame(MessageType.Regular, 1, 0, Buffer.alloc(MAX_MESSAGE_SIZE))
    const acceptedError = vi.fn()
    const accepted = new FrameDecoder(vi.fn(), acceptedError)

    accepted.feed(Buffer.concat([maximumFrame, Buffer.alloc(1024 * 1024)]))

    expect(acceptedError).not.toHaveBeenCalled()
    expect(accepted.drain()).toHaveLength(1024 * 1024)

    const excessError = vi.fn()
    const excess = new FrameDecoder(vi.fn(), excessError)
    excess.feed(Buffer.concat([maximumFrame, Buffer.alloc(1024 * 1024 + 1)]))

    expect(excessError).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('retained-input') })
    )
    expect(excess.drain()).toHaveLength(0)
  })

  it('emits the first frame synchronously and preserves order through self-pause', () => {
    const scheduler = createScheduler()
    const seen: number[] = []
    let decoder: FrameDecoder
    const pause = vi.fn(() => decoder.feed(frame(4)))
    const resume = vi.fn()
    decoder = new FrameDecoder((decoded) => seen.push(decoded.id), undefined, {
      maxFramesPerTurn: 1,
      schedule: scheduler.schedule,
      cancelScheduled: scheduler.cancel,
      pause,
      resume
    })

    decoder.feed(Buffer.concat([frame(1), frame(2), frame(3)]))

    expect(seen).toEqual([1])
    expect(pause).toHaveBeenCalledTimes(1)
    expect(scheduler.pending()).toBe(1)

    scheduler.runNext()
    scheduler.runNext()
    scheduler.runNext()

    expect(seen).toEqual([1, 2, 3, 4])
    expect(pause).toHaveBeenCalledTimes(1)
    expect(resume).toHaveBeenCalledTimes(1)
    expect(scheduler.pending()).toBe(0)
  })

  it('contains a throwing continuation, resets residue, and reports one typed error', () => {
    const scheduler = createScheduler()
    const seen: number[] = []
    const onError = vi.fn()
    const pause = vi.fn()
    const resume = vi.fn()
    const decoder = new FrameDecoder(
      (decoded) => {
        if (decoded.id === 2) {
          throw new Error('frame owner failed')
        }
        seen.push(decoded.id)
      },
      onError,
      {
        maxFramesPerTurn: 1,
        schedule: scheduler.schedule,
        cancelScheduled: scheduler.cancel,
        pause,
        resume
      }
    )

    decoder.feed(Buffer.concat([frame(1), frame(2), frame(3)]))
    expect(() => scheduler.runNext()).not.toThrow()

    expect(seen).toEqual([1])
    expect(onError).toHaveBeenCalledExactlyOnceWith(expect.any(FrameDecoderContinuationError))
    expect(onError.mock.calls[0]?.[0]).toMatchObject({
      name: 'FrameDecoderContinuationError',
      cause: expect.objectContaining({ message: 'frame owner failed' })
    })
    expect(pause).toHaveBeenCalledTimes(1)
    expect(resume).toHaveBeenCalledTimes(1)
    expect(scheduler.pending()).toBe(0)
    expect(decoder.drain()).toHaveLength(0)

    decoder.feed(frame(4))
    expect(seen).toEqual([1, 4])
  })

  // Contain synchronous frame-owner throws: escaping a socket data callback would kill every relay-held PTY/session.
  it('contains a frame owner that throws on the synchronous turn and reports one typed error', () => {
    const seen: number[] = []
    const onError = vi.fn()
    const pause = vi.fn()
    const resume = vi.fn()
    const decoder = new FrameDecoder(
      (decoded) => {
        if (decoded.id === 2) {
          throw new Error('frame owner failed')
        }
        seen.push(decoded.id)
      },
      onError,
      { pause, resume }
    )

    expect(() => decoder.feed(Buffer.concat([frame(1), frame(2), frame(3)]))).not.toThrow()

    expect(seen).toEqual([1])
    expect(onError).toHaveBeenCalledExactlyOnceWith(expect.any(FrameDecoderContinuationError))
    expect(onError.mock.calls[0]?.[0]).toMatchObject({
      cause: expect.objectContaining({ message: 'frame owner failed' })
    })
    expect(decoder.drain()).toHaveLength(0)
    expect(pause).not.toHaveBeenCalled()
    expect(resume).not.toHaveBeenCalled()

    decoder.feed(frame(4))
    expect(seen).toEqual([1, 4])
  })

  it('resynchronizes after an oversized payload across bounded discard turns', () => {
    const scheduler = createScheduler()
    const errors: Error[] = []
    const seen: number[] = []
    const decoder = new FrameDecoder(
      (decoded) => seen.push(decoded.id),
      (error) => errors.push(error),
      { schedule: scheduler.schedule, cancelScheduled: scheduler.cancel }
    )
    const oversizedLength = MAX_MESSAGE_SIZE + 1
    const header = Buffer.alloc(HEADER_LENGTH)
    header[0] = MessageType.Regular
    header.writeUInt32BE(1, 1)
    header.writeUInt32BE(oversizedLength, 9)

    decoder.feed(Buffer.concat([header, Buffer.alloc(oversizedLength), frame(2, 'after')]))

    expect(errors).toHaveLength(1)
    expect(seen).toHaveLength(0)
    expect(scheduler.pending()).toBe(1)
    scheduler.runNext()
    expect(seen).toEqual([2])
  })

  it('drain and reset cancel continuation ownership without replaying residue', () => {
    const scheduler = createScheduler()
    const seen: number[] = []
    const resume = vi.fn()
    const cancel = vi.fn(scheduler.cancel)
    const decoder = new FrameDecoder((decoded) => seen.push(decoded.id), undefined, {
      maxFramesPerTurn: 1,
      schedule: scheduler.schedule,
      cancelScheduled: cancel,
      resume
    })
    const second = frame(2, 'residue')

    decoder.feed(Buffer.concat([frame(1), second]))
    const residue = decoder.drain()

    expect(seen).toEqual([1])
    expect(residue.equals(second)).toBe(true)
    expect(cancel).toHaveBeenCalledTimes(1)
    expect(resume).toHaveBeenCalledTimes(1)
    expect(scheduler.pending()).toBe(0)

    decoder.feed(Buffer.concat([frame(3), frame(4)]))
    decoder.reset()
    expect(cancel).toHaveBeenCalledTimes(2)
    expect(scheduler.pending()).toBe(0)

    decoder.feed(frame(5))
    expect(seen).toEqual([1, 3, 5])
  })

  it('stops delivering queued frames after RelayDispatcher.dispose or a broken link', async () => {
    const totalFrames = FRAME_DECODER_MAX_FRAMES_PER_TURN + 1
    const batch = Buffer.concat(
      Array.from({ length: totalFrames }, (_, idx) =>
        frame(idx + 1, JSON.stringify({ jsonrpc: '2.0', id: idx + 1, method: 'ping' }))
      )
    )

    const seenAfterDispose: number[] = []
    const dispatcher = new RelayDispatcher(() => true)
    dispatcher.onRequest('ping', async () => {
      seenAfterDispose.push(seenAfterDispose.length + 1)
      return { ok: true }
    })

    dispatcher.feed(batch)
    const countAtDispose = seenAfterDispose.length
    expect(countAtDispose).toBeGreaterThan(0)
    expect(countAtDispose).toBeLessThan(totalFrames)

    dispatcher.dispose()
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(seenAfterDispose).toHaveLength(countAtDispose)

    // A broken write closes the link and must stop further feeds even before dispose().
    const seenAfterBreak: number[] = []
    const brokenDispatcher = new RelayDispatcher(() => {
      throw new Error('broken pipe')
    })
    try {
      brokenDispatcher.onRequest('ping', async () => {
        seenAfterBreak.push(seenAfterBreak.length + 1)
        return { ok: true }
      })
      brokenDispatcher.feed(frame(1, JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })))
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(brokenDispatcher.activeClientIds()).toEqual([])
      expect(seenAfterBreak).toHaveLength(1)
      brokenDispatcher.feed(frame(2, JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' })))
      await new Promise<void>((resolve) => setImmediate(resolve))
      expect(seenAfterBreak).toHaveLength(1)
    } finally {
      brokenDispatcher.dispose()
    }
  })
})
