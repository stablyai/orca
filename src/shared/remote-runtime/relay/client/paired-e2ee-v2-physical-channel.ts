import {
  createWsOutboundBackpressureQueue,
  type WsOutboundBackpressureQueue
} from '../../../network/websocket/ws-outbound-backpressure-queue'
import { WsInboundMessageQueue } from '../../../network/websocket/ws-inbound-message-queue'
import {
  PAIRED_E2EE_HOST_KEY_MISMATCH_MESSAGE,
  type PairedE2EEAuthCredential,
  type PairedE2EEClientHandshake,
  type PairedE2EEDeviceKeyCredential
} from '../../e2ee/paired-e2ee-client-handshake'
import {
  encodePacedReceipt,
  PacedFrameAssembler,
  type PacedLane
} from '../../e2ee/paired-e2ee-paced-frame'
import type { InflatedFrame } from '../../e2ee/paired-e2ee-compressed-frame'
import type { RelayClientSocket } from './relay-client-platform'
import { toError } from '../../../errors/to-error'

const UTF8_ENCODER = new TextEncoder()
const UTF8_DECODER = new TextDecoder()

type ChannelState = 'awaiting-ready' | 'awaiting-authenticated' | 'ready'
type OutboundItem = (
  | { kind: 'text'; plaintext: string }
  | { kind: 'binary'; plaintext: Uint8Array }
) & { attempted?: true }

// Match desktop E2EEChannel: tolerate isolated noise, fail fast on counter desync instead of waiting for liveness timeout.
const MAX_CONSECUTIVE_DECRYPT_FAILURES = 5

export type PairedE2EEClientCredential = PairedE2EEAuthCredential | PairedE2EEDeviceKeyCredential

export class PairedE2EEHostKeyMismatchError extends Error {
  constructor() {
    super(PAIRED_E2EE_HOST_KEY_MISMATCH_MESSAGE)
    this.name = 'PairedE2EEHostKeyMismatchError'
  }
}

export class PairedE2EEAuthenticationError extends Error {
  constructor(
    readonly code?: string,
    readonly deviceId?: string
  ) {
    super(
      code ? `E2EE device authentication rejected (${code})` : 'E2EE device authentication rejected'
    )
  }
}

/** One socket's E2EE v2 client: hello, ready, auth, then sealed frames in order. */
export class PairedE2EEV2PhysicalChannel {
  private state: ChannelState = 'awaiting-ready'
  private authSent = false
  private generation = 0
  private consecutiveDecryptFailures = 0
  private readonly pacedFrames = new PacedFrameAssembler()
  private readonly inbound: WsInboundMessageQueue
  private readonly outboundQueue: WsOutboundBackpressureQueue<OutboundItem>

  constructor(
    private readonly args: {
      handshake: PairedE2EEClientHandshake
      socket: Pick<RelayClientSocket, 'OPEN' | 'readyState' | 'bufferedAmount' | 'send'>
      credential: PairedE2EEClientCredential
      // What this client reads, declared in its auth: the host gates methods on them.
      clientCapabilities?: readonly string[]
      decodeBinary: (raw: unknown) => Uint8Array | null | Promise<Uint8Array | null>
      inflateFrame: (frame: Uint8Array) => InflatedFrame | null
      onReadyAccepted?: () => void
      onAuthenticated: () => void
      /** Part of a larger frame arrived: the link is alive though nothing is readable yet. */
      onPart?: (lane: PacedLane) => void
      onText: (plaintext: string) => void
      onBinary: (plaintext: Uint8Array) => void
      onError: (error: Error) => void
    }
  ) {
    if (args.handshake.framing !== 'v2') {
      throw new Error('E2EE v2 physical channel needs a v2 handshake')
    }
    const { channel } = args.handshake
    this.inbound = new WsInboundMessageQueue(
      (raw) => this.processMessage(raw, this.generation),
      (error) => args.onError(toError(error))
    )
    this.outboundQueue = createWsOutboundBackpressureQueue<OutboundItem>({
      // Why: encryption happens only when an admitted item reaches the wire,
      // so a bounded-queue rejection cannot burn an ordered v2 counter.
      send: (item) => {
        const frame =
          item.kind === 'text'
            ? channel.sealText(item.plaintext)
            : channel.sealBinary(item.plaintext)
        item.attempted = true
        args.socket.send(frame)
      },
      // Encode natively: Hermes interprets a per-unit loop, which held the phone's thread for each attachment chunk.
      byteLengthOf: (item) =>
        (item.kind === 'text' ? UTF8_ENCODER.encode(item.plaintext) : item.plaintext).length + 82,
      getBufferedAmount: () => args.socket.bufferedAmount,
      isWritable: () => args.socket.readyState === args.socket.OPEN,
      onOverflow: () => args.onError(new Error('E2EE v2 outbound buffer overflow'))
    })
  }

  start(): void {
    this.args.socket.send(this.args.handshake.helloText())
  }

  handleMessage(raw: unknown): Promise<void> {
    return this.inbound.enqueue(raw)
  }

  sendText(plaintext: string): boolean {
    return this.enqueueReady({ kind: 'text', plaintext })
  }

  // Pipeline post-auth RPCs right behind e2ee_auth (counter 0) in the same flight; desktop E2EEChannel activates synchronously on counter 0.
  sendEarlyText(plaintext: string): boolean {
    if ((this.state !== 'awaiting-authenticated' || !this.authSent) && this.state !== 'ready') {
      return false
    }
    this.outboundQueue.enqueue({ kind: 'text', plaintext })
    return true
  }

  sendBinary(plaintext: Uint8Array): boolean {
    return this.enqueueReady({ kind: 'binary', plaintext })
  }

  queuedBytes(): number {
    return this.outboundQueue.queuedBytes()
  }

  getTranscriptHashB64(): string | null {
    return this.args.handshake.transcriptHashB64()
  }

  getAuthKind(): 'token' | 'device-key' {
    return this.args.credential.kind
  }

  dispose(): void {
    this.generation++
    this.authSent = false
    this.consecutiveDecryptFailures = 0
    this.pacedFrames.reset()
    this.inbound.dispose()
    this.outboundQueue.dispose()
  }

  private processMessage(raw: unknown, generation: number): void | Promise<void> {
    if (generation !== this.generation) {
      return
    }
    if (this.state === 'awaiting-ready') {
      this.acceptReady(raw, generation)
      return
    }
    const { channel } = this.args.handshake
    if (typeof raw === 'string') {
      this.finishOpenedMessage(channel.openText(raw))
      return
    }
    const decoded = this.args.decodeBinary(raw)
    if (decoded === null || decoded instanceof Uint8Array) {
      this.finishOpenedMessage(decoded ? channel.openBinary(decoded) : null)
      return
    }
    return decoded.then((bytes) => {
      if (generation !== this.generation) {
        return
      }
      this.finishOpenedMessage(bytes ? channel.openBinary(bytes) : null)
    })
  }

  private finishOpenedMessage(plaintext: string | Uint8Array | null): void {
    if (plaintext === null) {
      if (this.state === 'awaiting-authenticated') {
        throw new Error('E2EE v2 authentication decryption failed')
      }
      if (++this.consecutiveDecryptFailures >= MAX_CONSECUTIVE_DECRYPT_FAILURES) {
        throw new Error('Too many E2EE v2 decryption failures')
      }
      return
    }
    this.consecutiveDecryptFailures = 0
    if (this.state === 'awaiting-authenticated') {
      const reply =
        typeof plaintext === 'string' ? this.args.handshake.classifyAuthReply(plaintext) : null
      if (reply?.kind === 'rejected') {
        throw new PairedE2EEAuthenticationError(
          reply.errorCode ?? undefined,
          reply.errorDeviceId ?? undefined
        )
      }
      if (reply?.kind !== 'authenticated') {
        throw new Error('Invalid E2EE v2 authenticated response')
      }
      this.state = 'ready'
      this.args.onAuthenticated()
    } else if (typeof plaintext === 'string') {
      this.args.onText(plaintext)
    } else {
      this.acceptBinary(plaintext)
    }
  }

  private acceptBinary(plaintext: Uint8Array): void {
    const part = this.pacedFrames.accept(plaintext)
    if (part) {
      // Ahead of our own uploads: a late receipt reads as a slow link.
      this.outboundQueue.enqueue(
        { kind: 'binary', plaintext: encodePacedReceipt(part.receipt) },
        { priority: 'high' }
      )
      if (!part.complete) {
        this.args.onPart?.(part.lane)
        return
      }
      if (part.complete.kind === 'text') {
        this.args.onText(UTF8_DECODER.decode(part.complete.bytes))
        return
      }
    }
    const frame = part?.complete?.bytes ?? plaintext
    const inflated = this.args.inflateFrame(frame)
    if (inflated?.kind === 'text') {
      this.args.onText(inflated.text)
    } else {
      this.args.onBinary(inflated?.bytes ?? frame)
    }
  }

  private acceptReady(raw: unknown, generation: number): void {
    if (typeof raw !== 'string') {
      throw new Error('Expected plaintext E2EE v2 ready')
    }
    const verdict = this.args.handshake.acceptReadyText(raw)
    if (verdict !== 'accepted') {
      if (verdict === 'host_key_mismatch') {
        throw new PairedE2EEHostKeyMismatchError()
      }
      throw new Error('Invalid E2EE v2 ready')
    }
    this.state = 'awaiting-authenticated'
    this.sendAuth(generation)
  }

  // Why direct, not queued: auth is counter 0; sync credentials seal synchronously so pipelined RPCs strictly follow it.
  private sendAuth(generation: number): void {
    const authOptions = this.args.clientCapabilities
      ? { clientCapabilities: this.args.clientCapabilities }
      : undefined
    try {
      const syncFrame = this.args.handshake.sealAuthSync?.(this.args.credential, authOptions)
      if (typeof syncFrame === 'string') {
        this.finishSendAuth(syncFrame, generation)
        return
      }
    } catch (error) {
      if (generation === this.generation) {
        this.args.onError(toError(error))
      }
      return
    }
    void this.args.handshake.sealAuth(this.args.credential, authOptions).then(
      (frame) => this.finishSendAuth(frame, generation),
      (error) => {
        if (generation === this.generation) {
          this.args.onError(toError(error))
        }
      }
    )
  }

  private finishSendAuth(frame: string, generation: number): void {
    if (generation !== this.generation) {
      return
    }
    try {
      this.args.socket.send(frame)
    } catch (error) {
      this.args.onError(toError(error))
      return
    }
    this.authSent = true
    this.args.onReadyAccepted?.()
  }

  private enqueueReady(item: OutboundItem): boolean {
    if (this.state !== 'ready') {
      return false
    }
    // Once the socket send starts, even a throw is ambiguous. Only refused frames may retry.
    return this.outboundQueue.enqueue(item) || !!item.attempted
  }
}
