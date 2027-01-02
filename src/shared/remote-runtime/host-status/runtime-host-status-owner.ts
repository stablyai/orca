import {
  runtimeHostStatusBlockedReason,
  runtimeHostStatusError,
  runtimeHostStatusFailure,
  UNREACHED_RUNTIME_HOST_CODES,
  uncheckedRuntimeHostStatusSnapshot,
  type RuntimeHostStatusResponse,
  type RuntimeHostStatusSnapshot
} from './runtime-host-status'
import { isRuntimeServerTooOld } from '../../execution-host/runtime-execution-host-health'
import { RuntimeHostStatusWaiters } from './runtime-host-status-waiters'

const RETRY_DELAYS_MS = [3_000, 6_000, 12_000, 30_000, 60_000]
// About ten minutes of tries; a host somebody stopped may stay so for days.
const QUICK_RECOVERIES = 14
const SLOW_RECOVERY_DELAY_MS = 5 * 60_000
let publicationSequence = 0

type StatusOwnerOptions = {
  environmentId: string
  pairingRevision: number
  persistent?: boolean
  request: (signal: AbortSignal) => Promise<RuntimeHostStatusResponse>
  verified: (response: Extract<RuntimeHostStatusResponse, { ok: true }>, active: boolean) => boolean
  publish: (snapshot: RuntimeHostStatusSnapshot) => void
  /** A shared agent's host: listed with no paired server's, so readers keep it by this mark. */
  sharedHost?: true
  isUnanswered?: () => boolean
  /** Asked while a verified server stays lost, when nothing probes it; must not start a stopped one.
   *  Answers what it saw on the host, if it looked. */
  recoverHungStart?: () => Promise<string | undefined>
}

/** One verification and one retry slot, shared by all readers of this connection. */
export class RuntimeHostStatusOwner {
  private active = false
  private disposed = false
  private persistent: boolean
  private retry: ReturnType<typeof setTimeout> | null = null
  /** Consecutive failed checks from any caller; only a verified status or a reconnect clears them. */
  private failures = 0
  /** A failed verdict stands until then: background refreshes reuse it and the owner retries at it. */
  private nextProbeAt = 0
  private failedSendAt?: number
  private recoveries = 0
  private recovering = false
  private seenOnHost: string | undefined
  private request: {
    controller: AbortController
    outage?: RuntimeHostStatusResponse
    retryAt: number
  } | null = null
  private requestKind: 'ordinary' | 'fresh' | 'send' = 'ordinary'
  private readonly waiters = new RuntimeHostStatusWaiters()
  private response: RuntimeHostStatusResponse = runtimeHostStatusFailure(
    'runtime_unavailable',
    'Status has not been checked.'
  )
  private snapshot: RuntimeHostStatusSnapshot

  constructor(private readonly options: StatusOwnerOptions) {
    this.persistent = options.persistent ?? false
    this.snapshot = uncheckedRuntimeHostStatusSnapshot(options, ++publicationSequence)
  }

  read(): RuntimeHostStatusSnapshot {
    return this.snapshot
  }

  activate(): void {
    if (this.active || this.disposed) {
      return
    }
    this.active = true
    this.startRequest()
  }

  acceptVerified(response: Extract<RuntimeHostStatusResponse, { ok: true }>): void {
    if (this.disposed) {
      return
    }
    this.active = true
    this.retireRequest()
    this.clearRetry()
    this.complete(response)
  }

  refresh(
    options: {
      timeoutMs?: number
      observeOnly?: true
      reconnect?: true | 'wsl'
      /** A user-requested check: probe now despite a recent failure, without reconnect side effects. */
      force?: true | 'send'
      directSendQueuedAt?: number
      signal?: AbortSignal
    } = {}
  ): Promise<RuntimeHostStatusResponse> {
    if (options.signal?.aborted) {
      return Promise.reject(options.signal.reason)
    }
    if (this.disposed) {
      return Promise.resolve(this.response)
    }
    this.active ||= !options.observeOnly
    const retry = options.force === 'send' ? 'send' : options.reconnect === 'wsl' ? 'wsl' : null
    if (options.reconnect) {
      delete this.request?.outage
      this.failures = 0
      this.recoveries = 0
      this.nextProbeAt = 0
      this.update({ verification: 'checking' })
    }
    if (this.snapshot.verification === 'blocked') {
      return Promise.resolve(this.response)
    }
    // Why: background callers retrying a down host would otherwise each restart verification,
    // publishing checking/unavailable far faster than the backoff schedule.
    const now = Date.now()
    // A send can keep checking after ordinary callers have received the outage.
    if (!options.force && this.request?.outage && now < this.request.retryAt) {
      return Promise.resolve(this.request.outage)
    }
    // Only a finished probe can cover sends that were already queued on this pairing.
    const covered =
      retry === 'send' &&
      this.failedSendAt !== undefined &&
      options.directSendQueuedAt !== undefined &&
      options.directSendQueuedAt < this.failedSendAt &&
      now >= this.failedSendAt &&
      now - this.failedSendAt < RETRY_DELAYS_MS[0]
    // An earlier automatic probe can fail after the server has already recovered.
    if (retry && !covered && this.request && this.requestKind === 'ordinary') {
      if (retry === 'wsl') {
        // Dialed before the host listened, it can hang until its time limit.
        this.retireRequest()
      } else {
        this.requestKind = retry
      }
    }
    if (
      (!options.force || covered) &&
      !this.request &&
      this.snapshot.verification === 'unavailable' &&
      (covered || now < this.nextProbeAt)
    ) {
      this.armRetry()
      return Promise.resolve(this.response)
    }
    const result = this.waiters.wait(
      options,
      !!this.request && this.requestKind === 'send',
      () => this.snapshot,
      () => {
        if (!this.active) {
          this.retireRequest()
        }
      }
    )
    if (options.force && this.snapshot.verification === 'unavailable') {
      this.update({ verification: 'checking' })
    }
    this.startRequest(retry)
    return result
  }

  connectionChanged(
    transport: RuntimeHostStatusSnapshot['transport'],
    remoteControl?: RuntimeHostStatusSnapshot['remoteControl']
  ): void {
    if (this.disposed) {
      return
    }
    const previous = this.snapshot.transport
    this.update({ transport, ...(remoteControl !== undefined ? { remoteControl } : {}) })
    if (transport === previous) {
      return
    }
    if (previous === 'ready') {
      this.retireRequest()
      this.clearRetry()
      if (this.snapshot.verification !== 'blocked') {
        this.update({ verification: 'unavailable' })
      }
    }
    if (transport === 'ready') {
      this.recoveries = 0
      this.seenOnHost = undefined
    } else if (transport === 'disconnected') {
      this.armRecovery()
    }
    if (transport === 'ready' && this.snapshot.verification !== 'blocked') {
      // A pre-reconnect answer cannot verify the new socket's runtime; check now without resetting the backoff.
      this.retireRequest()
      if (this.active || this.waiters.size > 0) {
        this.startRequest()
      }
    }
  }

  authenticationRejected(message = 'Pair this client again.', code = 'unauthorized'): void {
    if (this.disposed) {
      return
    }
    this.retireRequest()
    this.clearRetry()
    this.complete(runtimeHostStatusFailure(code, message))
  }

  dispose({ heldAtLaunch = false } = {}): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this.active = false
    this.retireRequest()
    this.clearRetry()
    this.response = runtimeHostStatusFailure(
      'runtime_manually_disconnected',
      'Runtime environment was disconnected or replaced.'
    )
    this.update({
      retired: true,
      ...(heldAtLaunch ? { heldAtLaunch } : {}),
      transport: 'disconnected',
      verification: 'blocked'
    })
    this.waiters.settle(this.response)
  }

  private retryDelay(): number {
    return RETRY_DELAYS_MS[Math.min(this.failures, RETRY_DELAYS_MS.length - 1)]
  }

  private startRequest(
    kind: 'wsl' | 'send' | null = null,
    recheck?: RuntimeHostStatusResponse
  ): void {
    if (this.disposed || this.request || this.snapshot.verification === 'blocked') {
      return
    }
    this.clearRetry()
    const controller = new AbortController()
    const outage = kind === 'send' ? (recheck ?? this.response) : undefined
    const retryAt = recheck ? Date.now() + this.retryDelay() : this.nextProbeAt
    this.request = { controller, outage, retryAt }
    this.requestKind = kind ? 'fresh' : 'ordinary'
    const verified = this.snapshot.verification === 'verified'
    // Background retries of an offline host keep showing it as offline.
    const offline = this.failures > 0 && this.snapshot.transport !== 'ready'
    if (kind !== 'wsl' && !offline && (recheck ? verified : !verified)) {
      this.update({ verification: 'checking' })
    }
    void this.verify(controller, kind === 'send')
  }

  private async verify(controller: AbortController, startedBySend: boolean): Promise<void> {
    let response: RuntimeHostStatusResponse
    try {
      response = await this.options.request(controller.signal)
    } catch (error) {
      response = runtimeHostStatusError(error)
      if (error instanceof TypeError || error instanceof SyntaxError) {
        console.error('Runtime status verification failed:', error)
        response = runtimeHostStatusFailure('invalid_runtime_response', error.message)
      }
    }
    if (this.request?.controller !== controller || this.disposed) {
      return
    }
    this.request = null
    const sending = startedBySend || this.requestKind === 'send'
    if (
      !response.ok &&
      UNREACHED_RUNTIME_HOST_CODES.has(response.error.code) &&
      this.requestKind === 'send' &&
      this.waiters.recheckSends(response)
    ) {
      this.startRequest('send', response)
      return
    }
    this.complete(response, sending)
  }

  private complete(response: RuntimeHostStatusResponse, sending = false): void {
    this.response = response
    if (response.ok) {
      this.failedSendAt = undefined
      this.failures = 0
      this.nextProbeAt = 0
      this.update({ status: response.result, checkedAt: Date.now(), verification: 'verified' })
      this.persistent = this.options.verified(response, this.active)
      if (isRuntimeServerTooOld({ status: response.result, checkedAt: 0 })) {
        // It holds no connection that would report its update, so ask again.
        this.nextProbeAt = Date.now() + RETRY_DELAYS_MS[4]
        this.armRetry()
      }
    } else {
      if (sending) {
        this.failedSendAt = Date.now()
      }
      const blockedReason = runtimeHostStatusBlockedReason(response)
      this.update({
        checkedAt: Date.now(),
        verification: blockedReason ? 'blocked' : 'unavailable',
        ...(blockedReason ? { blockedReason, status: null } : {})
      })
      if (!this.disposed && this.snapshot.verification !== 'blocked') {
        // A quick failed send during backoff should not postpone the next automatic check.
        const now = Date.now()
        if (!sending || now >= this.nextProbeAt) {
          this.nextProbeAt = now + this.retryDelay()
          this.failures++
        }
        this.clearRetry()
        this.armRetry()
      }
    }
    this.waiters.settle(response)
  }

  private armRetry(): void {
    if (this.persistent && this.snapshot.transport !== 'ready') {
      this.armRecovery()
      return
    }
    if (this.retry || !this.active) {
      return
    }
    this.retry = setTimeout(
      () => {
        this.retry = null
        this.startRequest()
      },
      Math.max(0, this.nextProbeAt - Date.now())
    )
  }

  /** The control connection redials a lost server, but only this replaces one that hangs in its start. */
  private armRecovery(): void {
    const recover = this.options.recoverHungStart
    const lost = (): boolean =>
      this.active &&
      this.persistent &&
      this.snapshot.transport !== 'ready' &&
      this.snapshot.verification !== 'blocked'
    if (!recover || this.retry || this.recovering || !lost()) {
      return
    }
    const delay =
      this.recoveries < QUICK_RECOVERIES
        ? RETRY_DELAYS_MS[Math.min(this.recoveries, RETRY_DELAYS_MS.length - 1)]
        : SLOW_RECOVERY_DELAY_MS
    this.recoveries++
    this.retry = setTimeout(async () => {
      this.retry = null
      if (!lost()) {
        return
      }
      this.recovering = true
      try {
        this.noteSeenOnHost(await recover())
      } catch (error) {
        console.warn('Could not check a lost server for a hung start:', error)
      }
      this.recovering = false
      this.armRecovery()
    }, delay)
  }

  /** A new process or version there means somebody is starting a server, so the slow pace ends. */
  private noteSeenOnHost(seen: string | undefined): void {
    if (seen === undefined) {
      return
    }
    if (this.seenOnHost !== undefined && seen !== this.seenOnHost) {
      this.recoveries = Math.min(this.recoveries, RETRY_DELAYS_MS.length - 1)
    }
    this.seenOnHost = seen
  }

  private retireRequest(): void {
    const request = this.request
    this.request = null
    request?.controller.abort()
  }

  private clearRetry(): void {
    if (this.retry) {
      clearTimeout(this.retry)
    }
    this.retry = null
  }

  private update(patch: Partial<RuntimeHostStatusSnapshot>): void {
    const { blockedReason, unanswered: _previous, ...next } = { ...this.snapshot, ...patch }
    // Why: a retired owner is a disconnect, not a refusal, so it never carries a reason.
    const keepReason = blockedReason && next.verification === 'blocked' && !next.retired
    // A ready connection hears the server, whatever its status checks do.
    const mayBeUnanswered = !next.retired && next.transport !== 'ready'
    this.snapshot = {
      ...next,
      ...(keepReason ? { blockedReason } : {}),
      ...(mayBeUnanswered && this.options.isUnanswered?.() ? { unanswered: true } : {}),
      sequence: ++publicationSequence
    }
    this.options.publish(this.snapshot)
  }
}
