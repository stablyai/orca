import {
  runtimeHostStatusBlockedReason,
  runtimeHostStatusError,
  runtimeHostStatusFailure,
  runtimeHostStatusTimeout,
  UNREACHED_RUNTIME_HOST_CODES,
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
  recheck?: () => void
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
  private requestKind: 'ordinary' | 'fresh' | 'wsl' | 'send' = 'ordinary'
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
      force?: true | 'send'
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
    // An earlier automatic probe can fail after the server has already recovered.
    if (retry && this.request && this.requestKind === 'ordinary') {
      this.requestKind = retry
    }
    if (options.reconnect) {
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
      const timeout = (): void => {
        release()
        resolve(runtimeHostStatusTimeout(this.snapshot.transport))
      }
      let timer = setTimeout(timeout, options.timeoutMs ?? REQUEST_TIMEOUT_MS)
      const waiter: Waiter = {
        resolve,
        cleanup: () => {
          clearTimeout(timer)
          options.signal?.removeEventListener('abort', abort)
        }
      }
      if (retry === 'send' && this.requestKind === 'send' && options.timeoutMs === undefined) {
        waiter.recheck = () => {
          clearTimeout(timer)
          timer = setTimeout(timeout, REQUEST_TIMEOUT_MS)
          delete waiter.recheck
        }
      }
      this.waiters.add(waiter)
      options.signal?.addEventListener('abort', abort, { once: true })
    })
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

  private startRequest(kind: 'wsl' | 'send' | null = null, recheck = false): void {
    if (this.disposed || this.request || this.snapshot.verification === 'blocked') {
      return
    }
    this.clearRetry()
    const controller = new AbortController()
    this.request = controller
    this.requestKind = kind ? 'fresh' : 'ordinary'
    if (!recheck && kind !== 'wsl' && this.snapshot.verification !== 'verified') {
      this.update({ verification: 'checking' })
    }
    void this.verify(controller, kind === 'send')
  }

  private async verify(controller: AbortController, sending: boolean): Promise<void> {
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
      !response.ok &&
      UNREACHED_RUNTIME_HOST_CODES.has(response.error.code) &&
      (this.requestKind === 'send' ||
        (this.requestKind === 'wsl' && response.error.code !== 'runtime_unavailable'))
    ) {
      for (const waiter of this.waiters) {
        waiter.recheck?.()
      }
      this.startRequest(this.requestKind, true)
      return
    }
    this.complete(response, sending)
  }

  private complete(response: RuntimeHostStatusResponse, sending = false): void {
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
      if (!this.disposed && this.snapshot.verification !== 'blocked') {
        // A quick failed send during backoff should not postpone the next automatic check.
        const now = Date.now()
        if (!sending || now >= this.nextProbeAt) {
          this.nextProbeAt =
            now + RETRY_DELAYS_MS[Math.min(this.failures++, RETRY_DELAYS_MS.length - 1)]
        }
        this.clearRetry()
        this.armRetry()
      }
    }
    this.settleWaiters()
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
