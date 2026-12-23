import {
  runtimeHostStatusBlockedReason,
  runtimeHostStatusError,
  runtimeHostStatusFailure,
  uncheckedRuntimeHostStatusSnapshot,
  type RuntimeHostStatusResponse,
  type RuntimeHostStatusSnapshot
} from './runtime-host-status'

const RETRY_DELAYS_MS = [3_000, 6_000, 12_000, 30_000, 60_000]
const REQUEST_TIMEOUT_MS = 15_000
let publicationSequence = 0

type Waiter = {
  resolve: (response: RuntimeHostStatusResponse) => void
  cleanup: () => void
}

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
  private request: AbortController | null = null
  private requestKind: 'ordinary' | 'reconnect' | 'recheck-on-failure' = 'ordinary'
  private readonly waiters = new Set<Waiter>()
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
      force?: true
      signal?: AbortSignal
    } = {}
  ): Promise<RuntimeHostStatusResponse> {
    if (options.signal?.aborted) {
      return Promise.reject(options.signal.reason)
    }
    if (this.disposed) {
      return Promise.resolve(this.response)
    }
    if (!options.observeOnly) {
      this.active = true
    }
    if (options.reconnect) {
      // A reused WSL listener can still have a probe from before the server recovered.
      if (options.reconnect === 'wsl' && this.request && this.requestKind === 'ordinary') {
        this.requestKind = 'recheck-on-failure'
      }
      this.failures = 0
      this.nextProbeAt = 0
      this.update({ verification: 'checking' })
    }
    if (this.snapshot.verification === 'blocked') {
      return Promise.resolve(this.response)
    }
    // Why: background callers retrying a down host would otherwise each restart verification,
    // publishing checking/unavailable far faster than the backoff schedule.
    if (
      !options.force &&
      !this.request &&
      this.snapshot.verification === 'unavailable' &&
      Date.now() < this.nextProbeAt
    ) {
      this.armRetry()
      return Promise.resolve(this.response)
    }
    const result = new Promise<RuntimeHostStatusResponse>((resolve, reject) => {
      const release = (): void => {
        waiter.cleanup()
        this.waiters.delete(waiter)
        if (!this.active && this.waiters.size === 0) {
          this.retireRequest()
        }
      }
      const abort = (): void => {
        release()
        reject(options.signal?.reason)
      }
      const timer = setTimeout(() => {
        release()
        resolve(
          runtimeHostStatusFailure(
            'runtime_unavailable',
            this.snapshot.transport === 'ready'
              ? 'Status request timed out.'
              : 'Timed out waiting for the remote Orca runtime.'
          )
        )
      }, options.timeoutMs ?? REQUEST_TIMEOUT_MS)
      const waiter: Waiter = {
        resolve,
        cleanup: () => {
          clearTimeout(timer)
          options.signal?.removeEventListener('abort', abort)
        }
      }
      this.waiters.add(waiter)
      options.signal?.addEventListener('abort', abort, { once: true })
    })
    this.startRequest(options.reconnect === 'wsl')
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

  dispose(): void {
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
    this.update({ retired: true, transport: 'disconnected', verification: 'blocked' })
    this.settleWaiters()
  }

  private startRequest(wslReconnect = false): void {
    if (this.disposed || this.request || this.snapshot.verification === 'blocked') {
      return
    }
    this.clearRetry()
    const controller = new AbortController()
    this.request = controller
    this.requestKind = wslReconnect ? 'reconnect' : 'ordinary'
    if (this.snapshot.verification !== 'verified' && !wslReconnect) {
      this.update({ verification: 'checking' })
    }
    void this.verify(controller)
  }

  private async verify(controller: AbortController): Promise<void> {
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
    if (this.request !== controller || this.disposed) {
      return
    }
    this.request = null
    if (
      this.requestKind === 'recheck-on-failure' &&
      !response.ok &&
      (response.error.code === 'remote_runtime_unavailable' ||
        response.error.code === 'runtime_timeout')
    ) {
      this.startRequest(true)
      return
    }
    this.complete(response)
  }

  private complete(response: RuntimeHostStatusResponse): void {
    this.response = response
    if (response.ok) {
      this.failures = 0
      this.nextProbeAt = 0
      this.update({ status: response.result, checkedAt: Date.now(), verification: 'verified' })
      this.persistent = this.options.verified(response, this.active)
    } else {
      const blockedReason = runtimeHostStatusBlockedReason(response)
      this.update({
        checkedAt: Date.now(),
        verification: blockedReason ? 'blocked' : 'unavailable',
        ...(blockedReason ? { blockedReason, status: null } : {})
      })
      this.scheduleRetry()
    }
    this.settleWaiters()
  }

  private scheduleRetry(): void {
    if (this.disposed || this.snapshot.verification === 'blocked') {
      return
    }
    // Why: passive failures count too, so callers polling faster than the owner's retry still back off.
    this.nextProbeAt =
      Date.now() + RETRY_DELAYS_MS[Math.min(this.failures++, RETRY_DELAYS_MS.length - 1)]
    this.clearRetry()
    this.armRetry()
  }

  private armRetry(): void {
    if (this.retry || !this.active || (this.persistent && this.snapshot.transport !== 'ready')) {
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

  private settleWaiters(): void {
    for (const waiter of this.waiters) {
      waiter.cleanup()
      waiter.resolve(this.response)
    }
    this.waiters.clear()
  }

  private retireRequest(): void {
    const request = this.request
    this.request = null
    request?.abort()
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
