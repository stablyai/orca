import { describe, expect, it, vi } from 'vitest'
import {
  decodeMediaFileStreamFrame,
  encodeMediaFileStreamFrame,
  MEDIA_FILE_STREAM_FRAME_BYTES as FRAME
} from './media-file-stream'
import { MediaFileStreamReceiver } from './media-file-stream-receiver'

const version = { size: 10 * FRAME, mtime: 5, ctime: 6 }

function receiver(bufferFrames: number, ackReplies: Promise<void> = Promise.resolve()) {
  const acks: number[] = []
  const onFailed = vi.fn<(error: Error) => void>()
  const stream = new MediaFileStreamReceiver({
    offset: FRAME,
    length: 9 * FRAME,
    bufferBytes: bufferFrames * FRAME,
    version,
    ack: async (bytes) => {
      acks.push(bytes / FRAME)
      await ackReplies
    },
    decodeBase64: (content) => Buffer.from(content, 'base64'),
    onFailed
  })
  const send = (index: number): void =>
    stream.data(index * FRAME, new Uint8Array(FRAME).fill(index))
  return { stream, acks, onFailed, send }
}

describe('media file stream frames', () => {
  it('keeps an offset past 4 GiB and refuses other binary frames', () => {
    const encoded = encodeMediaFileStreamFrame({
      streamId: 0xffff_ffff,
      offset: 5_000_000_001,
      bytes: new Uint8Array([7, 8])
    })
    expect(decodeMediaFileStreamFrame(encoded)).toEqual({
      streamId: 4_294_967_295,
      offset: 5_000_000_001,
      bytes: new Uint8Array([7, 8])
    })
    encoded[0] = 0x74
    expect(decodeMediaFileStreamFrame(encoded)).toBeNull()
  })
})

describe('MediaFileStreamReceiver', () => {
  it('stops acking once its buffer is full and resumes as frames are taken', async () => {
    const { stream, acks, send } = receiver(2)
    stream.event({ type: 'start', ...version })
    for (const index of [1, 2, 3, 4]) {
      send(index)
    }
    expect(acks).toEqual([1, 2])
    expect((await stream.take(FRAME))[0]).toBe(1)
    expect((await stream.take(2 * FRAME))[0]).toBe(2)
    expect(acks).toEqual([1, 2, 3, 4])
  })

  it('hands a frame to a reader already waiting for it and releases the ones skipped', async () => {
    const { stream, acks, send } = receiver(1)
    stream.event({ type: 'start', ...version })
    send(1)
    const waiting = stream.take(5 * FRAME)
    for (const index of [2, 3, 4, 5]) {
      send(index)
    }
    expect((await waiting)[0]).toBe(5)
    expect(stream.covers(2 * FRAME)).toBe(false)
    expect((await stream.take(4 * FRAME))[0]).toBe(4)
    expect(acks.at(-1)).toBe(5)
  })

  it('does not cover a frame already handed to a reader that left', async () => {
    const { stream, send } = receiver(4)
    stream.event({ type: 'start', ...version })
    send(1)
    const abandoned = stream.take(3 * FRAME)
    send(2)
    send(3)
    expect((await abandoned)[0]).toBe(3)
    expect(stream.covers(3 * FRAME)).toBe(false)
    expect(stream.covers(4 * FRAME)).toBe(true)
  })

  it('sends the newest ack once an earlier one is answered', async () => {
    const replies = Promise.withResolvers<void>()
    const { stream, acks, send } = receiver(9, replies.promise)
    stream.event({ type: 'start', ...version })
    for (const index of [1, 2, 3, 4, 5, 6, 7]) {
      send(index)
    }
    expect(acks).toEqual([1, 2, 3, 4])
    replies.resolve()
    await vi.waitFor(() => expect(acks).toEqual([1, 2, 3, 4, 7]))
  })

  it.each([
    [
      'another version',
      (r: ReturnType<typeof receiver>) =>
        r.stream.event({ type: 'start', size: version.size, mtime: 9 }),
      'The file changed on its host while it was being read.'
    ],
    [
      'a gap',
      (r: ReturnType<typeof receiver>) => (
        r.stream.event({ type: 'start', ...version }),
        r.send(2)
      ),
      'The host sent an unexpected part of the file.'
    ],
    [
      'bytes before the version is known',
      (r: ReturnType<typeof receiver>) => r.send(1),
      'The host sent an unexpected part of the file.'
    ],
    [
      'a replayed start',
      (r: ReturnType<typeof receiver>) => {
        r.stream.event({ type: 'start', ...version })
        r.stream.event({ type: 'start', ...version })
      },
      'The host sent an unreadable part of the file.'
    ],
    [
      'an early end',
      (r: ReturnType<typeof receiver>) => {
        r.stream.event({ type: 'start', ...version })
        r.stream.event({ type: 'end' })
      },
      'The host sent an unreadable part of the file.'
    ]
  ])('fails its readers on %s', async (_name, act, message) => {
    const run = receiver(2)
    const waiting = run.stream.take(FRAME)
    const outcome = expect(waiting).rejects.toThrow(message)
    act(run)
    await outcome
    expect(run.onFailed).toHaveBeenCalledOnce()
  })
})
