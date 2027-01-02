import { HEADER_LENGTH } from '#shared/remote-runtime/relay/relay-frame-decoder'
import type { DecodedFrame } from '#shared/remote-runtime/relay/relay-frame-decoder-contract'
import { errorMessage } from '#shared/errors/error-message'
import { FrameDecoder } from '../wire/relay-frame-decoder'
import {
  KEEPALIVE_SEND_MS,
  MessageType,
  encodeKeepAliveFrame,
  encodePreparedJsonRpcFrame,
  parseJsonRpcMessage,
  type JsonRpcMessage,
  type PreparedJsonRpcPayload
} from '../wire/protocol'
import { DispatcherClientWriter } from '../writer/dispatcher-client-writer'
import type {
  RelayClientSinkOptions,
  RelayClientWrite,
  SinkWriteSettlement
} from '../writer/dispatcher-writer-sink'

type RelayLinkEvents = {
  onMessage: (message: JsonRpcMessage) => void
  /** Queued bytes left the writer, so refused frames may fit now. */
  onCapacity: () => void
  /** The link broke on its own; dispose() does not report here. */
  onBroken: () => void
}

export function relayFrameBytes(payload: PreparedJsonRpcPayload): number {
  return HEADER_LENGTH + payload.byteLength
}

/** The framed byte stream to the host: sequence numbers, keepalives and one bounded writer. */
export class RelayLink {
  private readonly decoder: FrameDecoder
  private readonly writer: DispatcherClientWriter
  private readonly keepaliveTimer: ReturnType<typeof setInterval>
  private nextOutgoingSeq = 1
  private highestReceivedSeq = 0
  private closed = false

  constructor(
    write: RelayClientWrite,
    sinkOptions: RelayClientSinkOptions | undefined,
    private readonly events: RelayLinkEvents
  ) {
    this.decoder = new FrameDecoder(
      (frame) => this.receive(frame),
      (error) => this.breakLink(error)
    )
    this.writer = new DispatcherClientWriter(write, sinkOptions, (error) => this.breakLink(error))
    this.writer.onCapacity(events.onCapacity)
    this.keepaliveTimer = setInterval(() => this.sendKeepalive(), KEEPALIVE_SEND_MS)
    // Why: unref so the keepalive interval doesn't pin the event loop and block process exit.
    this.keepaliveTimer.unref()
  }

  get isClosed(): boolean {
    return this.closed
  }

  get producerFrameCapacity(): number {
    return this.writer.producerFrameCapacity
  }

  canSendProducerFrame(bytes: number): boolean {
    return this.writer.canEnqueueProducer(bytes)
  }

  feed(data: Buffer): void {
    if (this.closed) {
      return
    }
    try {
      this.decoder.feed(data)
    } catch (err) {
      process.stderr.write(`[relay] Protocol error: ${errorMessage(err)}\n`)
    }
  }

  /** False when the frame was refused; a full lane never breaks the link. */
  send(
    payload: PreparedJsonRpcPayload,
    lane: 'control' | 'legacy-response' | 'ordinary',
    onSettled?: (result: SinkWriteSettlement) => void
  ): boolean {
    if (this.closed) {
      return false
    }
    return this.writer.enqueue(
      lane,
      () => encodePreparedJsonRpcFrame(payload, this.nextOutgoingSeq++, this.highestReceivedSeq),
      relayFrameBytes(payload),
      onSettled,
      true
    )
  }

  /** Bytes outside the framing, such as the ready sentinel. */
  sendUnframed(data: Buffer): boolean {
    if (this.closed) {
      return false
    }
    return this.writer.enqueue('control', () => data, data.length)
  }

  stopKeepalive(): void {
    clearInterval(this.keepaliveTimer)
  }

  close(error: Error): void {
    this.closed = true
    this.stopKeepalive()
    this.decoder.reset()
    this.writer.close(error)
  }

  private breakLink(error: Error): void {
    if (this.closed) {
      return
    }
    this.close(error)
    this.events.onBroken()
    process.stderr.write(`[relay] Client write closed: ${error.message}\n`)
  }

  private receive(frame: DecodedFrame): void {
    if (this.closed) {
      return
    }
    if (frame.id > this.highestReceivedSeq) {
      this.highestReceivedSeq = frame.id
    }
    if (frame.type !== MessageType.Regular) {
      return
    }
    try {
      this.events.onMessage(parseJsonRpcMessage(frame.payload))
    } catch (err) {
      process.stderr.write(`[relay] Parse error: ${errorMessage(err)}\n`)
    }
  }

  private sendKeepalive(): void {
    if (this.closed) {
      return
    }
    this.writer.enqueue(
      'liveness',
      () => encodeKeepAliveFrame(this.nextOutgoingSeq++, this.highestReceivedSeq),
      HEADER_LENGTH
    )
  }
}
