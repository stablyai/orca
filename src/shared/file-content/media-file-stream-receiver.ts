import {
  MEDIA_FILE_STREAM_FRAME_BYTES,
  sameMediaFileVersion,
  type MediaFileStreamEvent,
  type MediaFileStreamVersion
} from './media-file-stream'

const STALL_MS = 20_000
// Each ack is a call, and a distant host would otherwise fill the call lane with them.
const MAX_ACKS_IN_FLIGHT = 4

export type MediaFileStreamReceiverOptions = {
  offset: number
  length: number
  /** Bytes held for the reader before the host is told to wait. */
  bufferBytes: number
  /** The version the reader is serving; another one fails the stream. */
  version: MediaFileStreamVersion
  ack: (receivedBytes: number) => Promise<unknown>
  decodeBase64: (content: string) => Uint8Array
  onFailed: (error: Error) => void
}

type Waiter = { resolve: (bytes: Uint8Array) => void; reject: (error: Error) => void }

/** The reading end of one stream: frames arrive in order and are taken by offset, skipping any the reader passes over. */
export class MediaFileStreamReceiver {
  private readonly frames = new Map<number, Uint8Array>()
  private readonly waiters = new Map<number, Waiter>()
  // Frames handed out ahead of `consumedTo`; the host never resends them.
  private readonly taken = new Set<number>()
  private received = 0
  private acked = 0
  private acksInFlight = 0
  // Everything before this offset has been taken or passed over.
  private consumedTo: number
  private started = false
  private failure: Error | null = null
  private stall: ReturnType<typeof setTimeout> | null = null

  constructor(private readonly options: MediaFileStreamReceiverOptions) {
    this.consumedTo = options.offset
  }

  get failed(): boolean {
    return this.failure !== null
  }

  get delivered(): boolean {
    return this.received > 0
  }

  /** Whether `offset` starts a frame this stream still holds or will reach within its buffer. */
  covers(offset: number): boolean {
    const { offset: start, length, bufferBytes } = this.options
    return (
      !this.failure &&
      offset >= this.consumedTo &&
      offset < start + length &&
      offset < Math.max(start + this.received, this.consumedTo) + bufferBytes &&
      (offset - start) % MEDIA_FILE_STREAM_FRAME_BYTES === 0 &&
      !this.waiters.has(offset) &&
      !this.taken.has(offset)
    )
  }

  /** The frame at `offset`. Frames before it stay until the reader is a frame past them. */
  take(offset: number): Promise<Uint8Array> {
    if (this.failure) {
      return Promise.reject(this.failure)
    }
    const held = this.frames.get(offset)
    if (held) {
      this.frames.delete(offset)
      this.consume(offset, held.byteLength)
      return Promise.resolve(held)
    }
    return new Promise((resolve, reject) => {
      this.waiters.set(offset, { resolve, reject })
      this.passOver(offset)
      this.watchStall()
    })
  }

  event(event: MediaFileStreamEvent | null): void {
    if (event?.type === 'data') {
      this.data(event.offset, this.options.decodeBase64(event.contentBase64))
    } else if (event?.type === 'start' && !this.started) {
      this.started = true
      if (!sameMediaFileVersion(event, this.options.version)) {
        this.fail(new Error('The file changed on its host while it was being read.'))
      }
    } else if (event?.type !== 'end' || this.received < this.options.length) {
      this.fail(new Error('The host sent an unreadable part of the file.'))
    }
  }

  data(offset: number, bytes: Uint8Array): void {
    if (this.failure) {
      return
    }
    const { offset: start, length } = this.options
    const expected = Math.min(MEDIA_FILE_STREAM_FRAME_BYTES, length - this.received)
    if (!this.started || offset !== start + this.received || bytes.byteLength !== expected) {
      this.fail(new Error('The host sent an unexpected part of the file.'))
      return
    }
    this.received += bytes.byteLength
    const waiter = this.waiters.get(offset)
    if (waiter) {
      this.waiters.delete(offset)
      this.consume(offset, bytes.byteLength)
      waiter.resolve(bytes)
    } else if (offset >= this.consumedTo) {
      this.frames.set(offset, bytes)
    }
    this.watchStall()
    this.sendAck()
  }

  fail(error: Error): void {
    if (this.failure) {
      return
    }
    this.failure = error
    this.clearStall()
    this.frames.clear()
    const waiters = [...this.waiters.values()]
    this.waiters.clear()
    this.options.onFailed(error)
    for (const waiter of waiters) {
      waiter.reject(error)
    }
  }

  private consume(offset: number, bytes: number): void {
    this.passOver(offset)
    // In-order reads advance here; an out-of-order one leaves its predecessor readable.
    if (offset === this.consumedTo) {
      this.consumedTo = offset + bytes
      this.taken.delete(offset)
      this.sendAck()
    } else {
      this.taken.add(offset)
    }
  }

  private passOver(offset: number): void {
    const keepFrom = offset - MEDIA_FILE_STREAM_FRAME_BYTES
    if (keepFrom > this.consumedTo) {
      this.consumedTo = keepFrom
      for (const held of this.frames.keys()) {
        if (held < keepFrom) {
          this.frames.delete(held)
        }
      }
      for (const handed of this.taken) {
        if (handed < keepFrom) {
          this.taken.delete(handed)
        }
      }
      this.sendAck()
    }
  }

  private sendAck(): void {
    const room = this.consumedTo - this.options.offset + this.options.bufferBytes
    const ack = Math.min(this.received, room)
    if (this.failure || ack <= this.acked || this.acksInFlight >= MAX_ACKS_IN_FLIGHT) {
      return
    }
    this.acked = ack
    this.acksInFlight += 1
    this.options.ack(ack).then(
      () => {
        this.acksInFlight -= 1
        this.sendAck()
      },
      (error: unknown) => this.fail(error instanceof Error ? error : new Error(String(error)))
    )
  }

  private watchStall(): void {
    this.clearStall()
    if (this.waiters.size > 0) {
      this.stall = setTimeout(
        () => this.fail(new Error('The host stopped sending the file.')),
        STALL_MS
      )
    }
  }

  private clearStall(): void {
    if (this.stall !== null) {
      clearTimeout(this.stall)
      this.stall = null
    }
  }
}
