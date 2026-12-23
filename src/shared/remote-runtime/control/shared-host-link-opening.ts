import { errorMessage } from '../../errors/error-message'
import { unrefTimer } from '../../timers/unref-timer'
import { pairedRuntimeConnectionToken } from '../pairing/paired-runtime-connection'
import { RelayOuterError } from '../relay/client/relay-e2ee-link'
import { RelayLinkLanesClient } from '../relay/client/relay-link-lanes-client'
import { MOBILE_RELAY_CLOSE_CODE } from '../relay/mobile-relay-close-codes'
import type { RelayHostFullBackoff } from './relay-host-full-backoff'
import type {
  AuthenticatedRuntimeChannel,
  AuthenticatedRuntimeChannelEvents,
  AuthenticatedRuntimeChannelOpener,
  ChannelClose
} from './remote-runtime-authenticated-channel'
import { createRelayCredentialCalls } from './remote-runtime-relay-credential-calls'
import { classifyRelayChannelError } from './remote-runtime-relay-dial-memory'
import { isLaneRefusal, lanesTurnedOff, listsLanes, signInOnLane } from './shared-host-lane-sign-in'
import type { ChannelClosed, LinkCarrier, LinkMember } from './shared-host-link-group'

const PROBE_CALL_PREFIX = 'relay-lanes-probe-'
const PROBE_TIMEOUT_MS = 10_000
// Another share's link is up, so its own dial (only to keep its credential) is not worth a long wait.
const OWN_CREDENTIAL_DIAL_MS = 10_000

type Opened = ReturnType<AuthenticatedRuntimeChannelOpener>

/** One attempt to open a share's channel, over whichever link it ends up on. */
export class LinkOpening {
  private inner: AuthenticatedRuntimeChannel | null = null
  private ended = false
  private carrying: LinkCarrier | null = null
  private stopStep = (): void => {}
  private readonly channel: AuthenticatedRuntimeChannel = {
    state: () => (this.ended ? 'closed' : (this.inner?.state() ?? 'connecting')),
    sendText: (text) => this.inner?.sendText(text) ?? false,
    sendBinary: (bytes) => this.inner?.sendBinary(bytes) ?? false,
    close: () => {
      if (!this.ended) {
        this.shut()
        this.releaseCarrier(null)
      }
    }
  }

  constructor(
    private readonly member: LinkMember,
    private readonly own: AuthenticatedRuntimeChannelOpener,
    private readonly clientCapabilities: readonly string[],
    private readonly events: AuthenticatedRuntimeChannelEvents
  ) {}

  start(): Opened {
    const { member } = this
    member.group.noteOpening(member)
    const { carrier } = member.group
    if (!member.ridesCarrier() || !carrier) {
      return this.dialOwn()
    }
    if (carrier.state === 'opening') {
      carrier.waiters.add(this)
      this.stopStep = () => void carrier.waiters.delete(this)
    } else {
      // After the caller holds this channel: its events must not come first.
      queueMicrotask(() => this.proceed())
    }
    return { ok: true, channel: this.channel }
  }

  /** The next step once the carrier's fate is known, or after a step of this opening's failed. */
  proceed(): void {
    if (this.ended) {
      return
    }
    this.stopStep()
    const { member } = this
    const { carrier } = member.group
    if (member.ridesCarrier() && carrier?.state === 'lanes') {
      if (member.needsOwnLink()) {
        this.keepOwnCredential()
      } else {
        this.openLane(carrier.lanes!)
      }
      return
    }
    const opened = this.start()
    if (!opened.ok) {
      this.finish([opened.error, 'protocol_error'])
    }
  }

  failWithCarrier(closed: ChannelClosed, room: RelayHostFullBackoff | null): void {
    const { member } = this
    const close = closed[2]
    if (room) {
      // Counted once in the wait the shares have together, so here only in one of this share's own.
      if (member.full() !== room) {
        member.full().refused('resume')
      }
    } else if (close) {
      member.args.noteDialFailed(
        new RelayOuterError(close.code, close.rejectedByRelayHello, close.reason)
      )
    }
    this.finish(closed)
  }

  /** Dials this share's own link: the host's carrier when it has none. */
  private dialOwn(): Opened {
    const { member } = this
    const { group } = member
    const carrier: LinkCarrier | null =
      group.deps.on() && !group.carrier
        ? { state: 'opening', waiters: new Set(), lanes: null }
        : null
    if (carrier) {
      group.carrier = carrier
      member.laneRefused = false
      this.carrying = carrier
    }
    const probe = createRelayCredentialCalls(
      pairedRuntimeConnectionToken(member.args.connection),
      (payload) => this.inner?.sendText(payload) ?? false,
      PROBE_CALL_PREFIX
    )
    const opened = this.own({
      ...this.events,
      onAuthenticated: () => {
        member.laneRefused = false
        this.events.onAuthenticated()
        if (carrier) {
          void this.probeLanes(carrier, probe)
        }
      },
      onText: (text) => {
        if (!probe.answer(text)) {
          this.events.onText(text)
        }
      },
      onBinary: (bytes) => {
        if (!carrier?.lanes?.deliver(bytes)) {
          this.events.onBinary(bytes)
        }
      },
      onClosed: (...closed) => {
        probe.failAll(closed[0])
        this.finish(closed)
      }
    })
    if (!opened.ok) {
      this.releaseCarrier(null)
      group.noteOpeningFailed(member)
      return opened
    }
    this.inner = opened.channel
    return { ok: true, channel: this.channel }
  }

  /** Asks the host, over the link just made, whether it takes lanes; every share waiting hears. */
  private async probeLanes(
    carrier: LinkCarrier,
    probe: ReturnType<typeof createRelayCredentialCalls>
  ): Promise<void> {
    const { group } = this.member
    const timer = setTimeout(() => probe.failAll(new Error('timed out')), PROBE_TIMEOUT_MS)
    unrefTimer(timer)
    const takesLanes = await probe.port.sendRequest('status.get', undefined).then(
      (answer) => answer.ok && listsLanes(answer.result),
      (error: unknown) => {
        if (!this.ended) {
          console.warn(
            '[shared-agents] could not ask the host about link lanes',
            errorMessage(error)
          )
        }
        return null
      }
    )
    clearTimeout(timer)
    if (this.ended || group.carrier !== carrier) {
      return
    }
    group.takesLanes = takesLanes ?? group.takesLanes
    if (takesLanes) {
      carrier.lanes = new RelayLinkLanesClient(
        (frame) => this.inner?.sendBinary(frame) ?? false,
        () => this.inner?.backlogBytes?.() ?? 0
      )
    }
    carrier.state = takesLanes ? 'lanes' : 'plain'
    const waiters = Array.from(carrier.waiters)
    carrier.waiters.clear()
    waiters.forEach((waiter) => waiter.proceed())
    if (takesLanes) {
      group.reopenIdle()
    }
  }

  /** A new share, or one whose Relay credential ages, dials once on its own to keep one, then rides. */
  private keepOwnCredential(): void {
    let stopDial = (): void => {}
    const endTurn = this.member.group.renewInTurn(() => {
      stopDial = this.dialToKeepCredential()
    })
    this.stopStep = () => {
      stopDial()
      endTurn()
    }
  }

  private dialToKeepCredential(): () => void {
    const { member } = this
    let settled = false
    member.dialingApart = true
    const ride = (): void => {
      if (settled || this.ended) {
        return
      }
      settled = true
      this.stopStep()
      const { carrier } = member.group
      if (member.ridesCarrier() && carrier?.lanes) {
        this.openLane(carrier.lanes)
      } else {
        this.proceed()
      }
    }
    const opened = this.own({
      onTransportOpen: () => {},
      onAuthenticating: () => {},
      onAuthenticated: () => {},
      onText: () => {},
      onBinary: () => {},
      onAnswer: () => {},
      onCredentialKept: ride,
      onClosed: (...closed) => {
        // Refused by Relay, or by the host, is this share's own answer; a full or unreached one isn't.
        if (closed[2] && !isCredentialRefused(closed[2])) {
          ride()
        } else if (!settled) {
          this.finish(closed)
        }
      }
    })
    if (!opened.ok) {
      member.dialingApart = false
      if (opened.error.closeCode === MOBILE_RELAY_CLOSE_CODE.LIMIT_EXCEEDED) {
        // Still waiting out a refusal of its own: the others' link carries it meanwhile.
        ride()
      } else {
        this.finish([opened.error, 'protocol_error'])
      }
      return () => {}
    }
    const timer = setTimeout(ride, OWN_CREDENTIAL_DIAL_MS)
    unrefTimer(timer)
    return () => {
      clearTimeout(timer)
      member.dialingApart = false
      opened.channel.close()
    }
  }

  /** Signs this share in on a lane, exactly as on a socket of its own. */
  private openLane(lanes: RelayLinkLanesClient): void {
    const { member } = this
    const lane = signInOnLane(lanes, member.args, this.clientCapabilities, {
      ...this.events,
      onFailed: (error, ready) => {
        if (this.ended) {
          return
        }
        const off = lanesTurnedOff(error)
        if (off) {
          member.group.lanesOff(lanes)
        }
        if (!ready && isLaneRefusal(error)) {
          member.laneRefused = !off
          this.inner = null
          this.proceed()
          return
        }
        member.args.noteDialFailed(error)
        const { clientError, close } = classifyRelayChannelError(error)
        this.finish([clientError, close ? 'socket_close' : 'protocol_error', close])
      }
    })
    this.inner = lane.channel
    lane.start()
  }

  private shut(): void {
    this.ended = true
    this.stopStep()
    this.inner?.close()
  }

  private finish(closed: ChannelClosed): void {
    if (this.ended) {
      return
    }
    this.shut()
    this.member.group.noteOpeningFailed(this.member)
    this.releaseCarrier(isHostWide(closed) ? closed : null)
    this.events.onClosed(...closed)
  }

  private releaseCarrier(hostWide: ChannelClosed | null): void {
    const carrier = this.carrying
    this.carrying = null
    if (carrier) {
      const { member } = this
      const full = member.full()
      // Any other outcome cleared it.
      const room = full.remainingMs() > 0 ? full : null
      // An invite's refusal isn't the host's: the next share dials.
      member.group.release(carrier, room && member.dialsInvite() ? null : hostWide, room)
    }
  }
}

/** Only a refusal of the whole host has a close code; Relay's word on one credential isn't one. */
function isHostWide([, , close]: ChannelClosed): boolean {
  return close !== undefined && !isCredentialRefused(close)
}

/** Relay's hello said so. Without one, the same code only ends a connection that was slow to start. */
function isCredentialRefused(close: ChannelClose): boolean {
  return (
    close.code === MOBILE_RELAY_CLOSE_CODE.BAD_OUTER_CREDENTIAL &&
    close.rejectedByRelayHello === true
  )
}
