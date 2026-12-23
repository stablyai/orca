import { MOBILE_RELAY_CLOSE_CODE } from '../relay/mobile-relay-close-codes'
import { RelayOuterError } from '../relay/client/relay-e2ee-link'
import { RemoteRuntimeClientError } from '../remote-runtime-client-error'

const HOST_FULL_RETRY_MIN_MS = 5_000
const HOST_FULL_RETRY_MAX_MS = 60_000
// One click or message asks a few times over: only the first is worth a dial.
const JUST_REFUSED_MS = 2_000

/**
 * Relay's own refusal of a credential it accepts: the host has as many connections as it takes. Relay
 * sends 4429 for passing trouble of its own too, but with another reason or outside its hello. Of an
 * invite it can also mean another try is under way, so an invite's refusal is paced, never called full.
 */
export function relayRefusedForRoom(error: Error): boolean {
  return (
    error instanceof RelayOuterError &&
    error.code === MOBILE_RELAY_CLOSE_CODE.LIMIT_EXCEEDED &&
    error.rejectedByRelayHello &&
    error.closeReason === 'relay connection rejected'
  )
}

/**
 * A full host is there, but has no room: redialing it soon only adds load. Each refusal in a row
 * doubles the wait, up to about a minute, jittered by a quarter either way so computers refused
 * together don't return together. Only another answer resets it.
 */
export class RelayHostFullBackoff {
  private refusals = 0
  private full = false
  private until = 0
  private refusedAt = Number.NEGATIVE_INFINITY

  constructor(
    private readonly now: () => number = Date.now,
    private readonly random: () => number = Math.random
  ) {}

  refused(dialed: 'invite' | 'resume'): void {
    this.refusals += 1
    this.full = dialed === 'resume'
    const waitMs = Math.min(
      HOST_FULL_RETRY_MIN_MS * 2 ** (this.refusals - 1),
      HOST_FULL_RETRY_MAX_MS
    )
    this.refusedAt = this.now()
    this.until = this.refusedAt + Math.floor(waitMs * (0.75 + 0.5 * this.random()))
  }

  /** Admitted, away, or unreachable: whatever it is now, it isn't known to be full. */
  clear(): void {
    this.refusals = 0
    this.full = false
    this.until = 0
  }

  /** The user asked for it, or the network came back: one dial now, and the next wait still grows. */
  lift(): void {
    if (this.now() - this.refusedAt >= JUST_REFUSED_MS) {
      this.until = 0
    }
  }

  remainingMs(): number {
    return Math.max(0, this.until - this.now())
  }

  isFull(): boolean {
    return this.full
  }
}

export function relayHostFullError(): RemoteRuntimeClientError {
  return new RemoteRuntimeClientError(
    'remote_runtime_unavailable',
    'That computer already has as many connections as it can take. Orca will try again.',
    { closeCode: MOBILE_RELAY_CLOSE_CODE.LIMIT_EXCEEDED }
  )
}
