import { authRejectionError, type MobileAccessVerifier } from '../../e2ee/paired-e2ee-auth-reply'
import {
  createWsOutboundBackpressureQueue,
  type WsOutboundBackpressureQueue
} from '../../../network/websocket/ws-outbound-backpressure-queue'
import { WsInboundMessageQueue } from '../../../network/websocket/ws-inbound-message-queue'
import type {
  PairedE2EEAuthCredential,
  PairedE2EEClientHandshake,
  PairedE2EEDeviceKeyCredential
} from '../../e2ee/paired-e2ee-client-handshake'
import type { InflatedFrame } from '../../e2ee/paired-e2ee-compressed-frame'
import type { RelayClientSocket } from './relay-client-platform'

function utf8ByteLengthFast(value: string): number {
  let bytes = 0
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index)
    if (code < 0x80) {
      bytes += 1
    } else if (code < 0x800) {
      bytes += 2
    } else if (code >= 0xd800 && code <= 0xdbff && index + 1 < value.length) {
      bytes += 4
      index += 1
    } else {
      bytes += 3
    }
  }
  return bytes
}

type ChannelState = 'awaiting-ready' | 'awaiting-authenticated' | 'ready'
type OutboundItem = { kind: 'text'; plaintext: string } | { kind: 'binary'; plaintext: Uint8Array }

// Match desktop E2EEChannel: tolerate isolated noise, fail fast on counter desync instead of waiting for liveness timeout.
const MAX_CONSECUTIVE_DECRYPT_FAILURES = 5

export type PairedE2EEClientCredential = PairedE2EEAuthCredential | PairedE2EEDeviceKeyCredential

export {
  PairedE2EEAuthenticationError,
  type MobileAccessVerifier
} from '../../e2ee/paired-e2ee-auth-reply'

/** One socket's E2EE v2 client: hello, ready, auth, then sealed frames in order. */
export class PairedE2EEV2PhysicalChannel {
  private state: ChannelState = 'awaiting-ready'
  private authSent = false
  private mobileChallenge: string | null = null
  private generation = 0
  private consecutiveDecryptFailures = 0
  private readonly inbound: WsInboundMessageQueue
  private readonly outboundQueue: WsOutboundBackpressureQueue<OutboundItem>

  constructor(
    private readonly args: {
      handshake: PairedE2EEClientHandshake
      socket: Pick<RelayClientSocket, 'OPEN' | 'readyState' | 'bufferedAmount' | 'send'>
      credential: PairedE2EEClientCredential
      mobileAccess?: MobileAccessVerifier
      // What this client reads, declared in its auth: the host gates methods on them.
      clientCapabilities?: readonly string[]
      decodeBinary: (raw: unknown) => Uint8Array | null | Promise<Uint8Array | null>
      inflateFrame: (frame: Uint8Array) => InflatedFrame | null
      onReadyAccepted?: () => void
      onAuthenticated: () => void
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
      (error) => args.onError(asError(error))
    )
    this.outboundQueue = createWsOutboundBackpressureQueue<OutboundItem>({
      // Why: encryption happens only when an admitted item reaches the wire,
      // so a bounded-queue rejection cannot burn an ordered v2 counter.
      send: (item) => {
        args.socket.send(
          item.kind === 'text'
            ? channel.sealText(item.plaintext)
            : channel.sealBinary(item.plaintext)
        )
      },
      byteLengthOf: (item) =>
        (item.kind === 'text' ? utf8ByteLengthFast(item.plaintext) : item.plaintext.length) + 82,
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
    if (
      (this.state !== 'awaiting-authenticated' ||
        !this.authSent ||
        this.mobileChallenge !== null) &&
      this.state !== 'ready'
    ) {
      return false
    }
    this.outboundQueue.enqueue({ kind: 'text', plaintext })
    return true
  }

  sendBinary(plaintext: Uint8Array): boolean {
    return this.enqueueReady({ kind: 'binary', plaintext })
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
    this.inbound.dispose()
    this.outboundQueue.dispose()
  }

  private processMessage(raw: unknown, generation: number): void | Promise<void> {
    if (generation !== this.generation) {
      return
    }
    if (this.state === 'awaiting-ready') {
      return this.acceptReady(raw, generation)
    }
    const { channel } = this.args.handshake
    if (typeof raw === 'string') {
      return this.finishOpenedMessage(channel.openText(raw))
    }
    const decoded = this.args.decodeBinary(raw)
    if (decoded === null || decoded instanceof Uint8Array) {
      return this.finishOpenedMessage(decoded ? channel.openBinary(decoded) : null)
    }
    return decoded.then((bytes) => {
      if (generation !== this.generation) {
        return
      }
      return this.finishOpenedMessage(bytes ? channel.openBinary(bytes) : null)
    })
  }

  private finishOpenedMessage(plaintext: string | Uint8Array | null): void | Promise<void> {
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
        typeof plaintext === 'string'
          ? this.args.handshake.classifyAuthReply(plaintext, this.mobileChallenge !== null)
          : null
      if (reply?.kind === 'rejected') {
        throw authRejectionError(reply, this.args.mobileAccess, this.mobileChallenge !== null)
      }
      if (reply?.kind !== 'authenticated') {
        throw new Error('Invalid E2EE v2 authenticated response')
      }
      if (this.mobileChallenge !== null) {
        return this.verifyHost(this.mobileChallenge, reply.mobileHostProof, this.generation)
      }
      if (this.args.mobileAccess?.requiresProof()) {
        throw new Error('Enterprise sign-in changed during handshake')
      }
      this.state = 'ready'
      this.args.onAuthenticated()
    } else if (typeof plaintext === 'string') {
      this.args.onText(plaintext)
    } else {
      const inflated = this.args.inflateFrame(plaintext)
      if (inflated?.kind === 'text') {
        this.args.onText(inflated.text)
      } else {
        this.args.onBinary(inflated?.bytes ?? plaintext)
      }
    }
  }

  private async verifyHost(
    challenge: string,
    proof: string | undefined,
    generation: number
  ): Promise<void> {
    if (
      !proof ||
      !this.authSent ||
      !(await this.args.mobileAccess?.verifyHostProof(challenge, proof))
    ) {
      throw new Error('Mobile host verification failed')
    }
    if (generation !== this.generation) {
      return
    }
    this.state = 'ready'
    this.args.onReadyAccepted?.()
    this.args.onAuthenticated()
  }

  private acceptReady(raw: unknown, generation: number): void | Promise<void> {
    if (typeof raw !== 'string') {
      throw new Error('Expected plaintext E2EE v2 ready')
    }
    if (this.args.handshake.acceptReadyText(raw) !== 'accepted') {
      throw new Error('Invalid E2EE v2 ready')
    }
    this.state = 'awaiting-authenticated'
    const mobile = this.args.mobileAccess
    if (mobile?.requiresProof()) {
      const challenge = this.getTranscriptHashB64()
      if (!challenge) {
        throw new Error('Missing mobile handshake transcript')
      }
      this.mobileChallenge = challenge
      return mobile.issueProof(challenge).then((proof) => {
        if (generation !== this.generation) {
          return
        }
        if (!proof) {
          mobile.requestSignIn()
          throw new Error('Enterprise sign-in required')
        }
        this.sendAuth(generation, proof)
      })
    }
    this.sendAuth(generation)
  }

  // Why direct, not queued: auth is counter 0; sync credentials seal synchronously so pipelined RPCs strictly follow it.
  private sendAuth(generation: number, mobileAccessProof?: string): void {
    const authOptions =
      this.args.clientCapabilities || mobileAccessProof
        ? { clientCapabilities: this.args.clientCapabilities, mobileAccessProof }
        : undefined
    try {
      const syncFrame = this.args.handshake.sealAuthSync?.(this.args.credential, authOptions)
      if (typeof syncFrame === 'string') {
        this.finishSendAuth(syncFrame, generation)
        return
      }
    } catch (error) {
      if (generation === this.generation) {
        this.args.onError(asError(error))
      }
      return
    }
    void this.args.handshake.sealAuth(this.args.credential, authOptions).then(
      (frame) => this.finishSendAuth(frame, generation),
      (error) => {
        if (generation === this.generation) {
          this.args.onError(asError(error))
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
      this.args.onError(asError(error))
      return
    }
    this.authSent = true
    // Delay even pipelined capability RPCs until the enterprise host proves its identity.
    if (this.mobileChallenge === null) {
      this.args.onReadyAccepted?.()
    }
  }

  private enqueueReady(item: OutboundItem): boolean {
    if (this.state !== 'ready') {
      return false
    }
    this.outboundQueue.enqueue(item)
    return true
  }
}
function asError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}
