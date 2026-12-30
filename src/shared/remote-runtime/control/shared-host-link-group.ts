// The shares of one computer, and the one Relay link between them.
import { runEachDespiteErrors } from '../../errors/run-each-despite-errors'
import { unrefTimer } from '../../timers/unref-timer'
import type { PairedRuntimeConnection } from '../pairing/paired-runtime-connection'
import type { RelayClientPlatform } from '../relay/client/relay-client-platform'
import type { RelayLinkLanesClient } from '../relay/client/relay-link-lanes-client'
import type { SharedHostLinkEntry } from '../relay/client/shared-host-relay-link'
import { RelayHostFullBackoff } from './relay-host-full-backoff'
import type { AuthenticatedRuntimeChannelEvents } from './remote-runtime-authenticated-channel'

// Relay ends a resume credential 30 days after its last renewal, and only its own link renews it.
const RENEW_OWN_CREDENTIAL_AFTER_MS = 10 * 24 * 60 * 60 * 1000

// A connection that never closes must not keep the other shares from theirs.
const RELEASE_TIMEOUT_MS = 5_000

export type ChannelClosed = Parameters<AuthenticatedRuntimeChannelEvents['onClosed']>

/** Whether shares may ride one link, asked per dial; the clock and jitter are a test's. */
export type SharedHostLinksDeps = {
  on: () => boolean
  now?: () => number
  random?: () => number
}

export type SharedHostLinkArgs = {
  connection: PairedRuntimeConnection
  relayHostId: string
  platform: RelayClientPlatform
  /** This share's own Relay credential. */
  entry: () => SharedHostLinkEntry | undefined
  /** The host went away behind another share's link: paces this one's next dial too. */
  noteDialFailed: (error: Error) => void
  /** Opens this share's connection now, unless it is open or its user closed it. */
  reopen?: () => void
}

/** A share's opening that waits to hear whether the host's link carries it. */
export type LinkWaiter = {
  proceed: () => void
  /** `room`: the wait the carrier's dial grew, when Relay refused it for want of room. */
  failWithCarrier: (closed: ChannelClosed, room: RelayHostFullBackoff | null) => void
}

/** The link other shares of the same host ride: whichever of them dialed first. */
export type LinkCarrier = {
  state: 'opening' | 'lanes' | 'plain'
  waiters: Set<LinkWaiter>
  lanes: RelayLinkLanesClient | null
}

export class LinkGroup {
  carrier: LinkCarrier | null = null
  /** What the host last said; null until it did. */
  takesLanes: boolean | null = null
  readonly full: RelayHostFullBackoff
  /** Shares whose last opening failed: each waits out a retry of its own. */
  private readonly idle = new Set<LinkMember>()
  // Shares about to dial on their own only to keep their credential: the first has its turn.
  private readonly renewals: { renew: () => void }[] = []

  constructor(readonly deps: SharedHostLinksDeps) {
    this.full = this.newBackoff()
  }

  newBackoff(): RelayHostFullBackoff {
    return new RelayHostFullBackoff(this.deps.now, this.deps.random)
  }

  now(): number {
    return (this.deps.now ?? Date.now)()
  }

  /**
   * Runs `renew` once no other share of the host is dialing to keep its credential, so together they
   * take one connection beyond the link's. `renew` answers how to end its dial. The answer here ends
   * that dial, or the wait for a turn; the turn passes on only when the dial's place is free again.
   */
  renewInTurn(renew: (onReleased: () => void) => () => void): () => void {
    let stopDial: (() => void) | null = null
    let bound: ReturnType<typeof setTimeout> | undefined
    const endTurn = (): void => {
      clearTimeout(bound)
      const at = this.renewals.indexOf(turn)
      if (at !== -1) {
        this.renewals.splice(at, 1)
      }
      if (at === 0) {
        this.runFirstRenewal()
      }
    }
    const turn = { renew: () => void (stopDial = renew(endTurn)) }
    if (this.renewals.push(turn) === 1) {
      this.runFirstRenewal()
    }
    return () => {
      if (!stopDial) {
        endTurn()
        return
      }
      // First: a dial whose sockets are closed already ends the turn at once.
      bound ??= setTimeout(endTurn, RELEASE_TIMEOUT_MS)
      unrefTimer(bound)
      stopDial()
    }
  }

  /** After the caller holds the answer above: a dial refused at once ends its turn too. */
  private runFirstRenewal(): void {
    const [turn] = this.renewals
    queueMicrotask(() => {
      if (turn && this.renewals[0] === turn) {
        turn.renew()
      }
    })
  }

  noteOpening(member: LinkMember): void {
    this.idle.delete(member)
  }

  noteOpeningFailed(member: LinkMember): void {
    if (member.args.reopen) {
      this.idle.add(member)
    }
  }

  /** Its connection closed for good: nothing is left to reopen. */
  noteClosedForGood(member: LinkMember): void {
    this.idle.delete(member)
  }

  /** The link takes lanes: a share waiting out its own retry can ride it now, for no dial. */
  reopenIdle(): void {
    // One the host refused, or that must dial first, keeps to its own retry.
    const riding = Array.from(this.idle).filter(
      (member) => member.ridesCarrier() && !member.needsOwnLink()
    )
    runEachDespiteErrors(riding, (member) => member.args.reopen?.())
  }

  /** The host turned lanes off: its link stays its own share's, and the others dial their own. */
  lanesOff(lanes: RelayLinkLanesClient): void {
    if (this.carrier?.lanes === lanes) {
      this.carrier.state = 'plain'
      this.takesLanes = false
    }
  }

  /** `carrier` ended, with why when the host or network ended it (null: only its own share did). */
  release(
    carrier: LinkCarrier,
    hostWide: ChannelClosed | null,
    room: RelayHostFullBackoff | null = null
  ): void {
    if (this.carrier !== carrier) {
      return
    }
    this.carrier = null
    const close = hostWide?.[2]
    carrier.lanes?.closeAll(close?.code ?? 1006, close?.wireReason ?? '')
    const waiters = Array.from(carrier.waiters)
    carrier.waiters.clear()
    runEachDespiteErrors(waiters, (waiter) =>
      hostWide ? waiter.failWithCarrier(hostWide, room) : waiter.proceed()
    )
  }
}

/** One share's place on its host's link. */
export class LinkMember {
  // This share's own wait, for a dial of its own: being refused says nothing of the link the others ride.
  private readonly ownFull: RelayHostFullBackoff
  /** The host took no lane of this share's: its own link says why, or has room. */
  laneRefused = false
  /** Dialing beside the link the others ride, to keep its credential. */
  dialingApart = false

  constructor(
    readonly group: LinkGroup,
    readonly args: SharedHostLinkArgs
  ) {
    this.ownFull = group.newBackoff()
  }

  /** The wait that a refusal of this share's dial grows: the group's, when it dials for all of them. */
  full(): RelayHostFullBackoff {
    const { carrier, deps, full, takesLanes } = this.group
    const dialsForAll =
      deps.on() &&
      // Of an invite, the same refusal can mean only that this one is busy.
      !this.dialsInvite() &&
      takesLanes !== false &&
      !this.laneRefused &&
      !this.dialingApart &&
      carrier?.state !== 'plain'
    return dialsForAll ? full : this.ownFull
  }

  dialsInvite(): boolean {
    const entry = this.args.entry()
    return !entry?.resume && !entry?.pendingResume
  }

  ridesCarrier(): boolean {
    const { carrier, deps } = this.group
    return deps.on() && carrier !== null && carrier.state !== 'plain' && !this.laneRefused
  }

  needsOwnLink(): boolean {
    const entry = this.args.entry()
    const renewedAt = entry?.resume?.renewedAt ?? 0
    return !entry?.resume || this.group.now() - renewedAt > RENEW_OWN_CREDENTIAL_AFTER_MS
  }
}
