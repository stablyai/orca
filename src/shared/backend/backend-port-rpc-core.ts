import {
  BackendRpcChannelBudget,
  BackendRpcStallWatch,
  DEFAULT_CHANNEL_BUCKET,
  readRpcControlMessage
} from './backend-port-rpc-limits'
import {
  lightweightBackendPortRpcValidator,
  type BackendPort,
  type BackendPortRpcCoreOptions,
  type BackendPortRpcValidator
} from './backend-port-rpc-validator'

export {
  defaultBackendRpcChannel,
  type BackendChannelLimits,
  type BackendPortRpcOptions
} from './backend-port-rpc-limits'
export {
  lightweightBackendPortRpcValidator,
  type BackendParsedRequest,
  type BackendParsedResponse,
  type BackendPort,
  type BackendPortRpcCoreOptions,
  type BackendPortRpcValidator
} from './backend-port-rpc-validator'

type Pending = {
  resolve(value: unknown): void
  reject(error: Error): void
  bucket: string
  idleExempt?: true
  settled?: true
  release?: () => void
}
type Admitted = { bucket: string; state: AbortController | true }

/** Responses retain a credit until consumed, bounding a slow document's native port queue. */
export class BackendPortRpcCore {
  private readonly pending = new Map<string, Pending>()
  private readonly pendingBudget: BackendRpcChannelBudget
  private readonly admitted = new Map<string, Admitted>()
  private readonly admittedBudget: BackendRpcChannelBudget
  private readonly stallWatch: BackendRpcStallWatch
  private readonly validator: BackendPortRpcValidator
  private readonly lifetime = new AbortController()
  private activeTrackedCalls = 0
  private activeStreams = 0
  private nextId = 1
  private nextPingId = 1
  private closed = false
  private readonly detach: (() => void)[]

  constructor(
    private readonly port: BackendPort,
    private readonly incarnation: string,
    private readonly invoke: (
      method: string,
      params: unknown,
      signal: AbortSignal
    ) => Promise<unknown>,
    private readonly onDisconnect: () => void = () => {},
    /** A reply from any other backend incarnation means this port outlived its owner. */
    private readonly peerIncarnation?: string,
    options?: BackendPortRpcCoreOptions
  ) {
    this.validator = options?.validator ?? lightweightBackendPortRpcValidator
    this.pendingBudget = new BackendRpcChannelBudget(options?.limits)
    this.admittedBudget = new BackendRpcChannelBudget(options?.limits)
    this.stallWatch = new BackendRpcStallWatch(
      options?.stallTimeoutMs,
      options?.probeTimeoutMs,
      () => this.port.postMessage({ ping: String(this.nextPingId++) }),
      options?.onStall
    )
    this.detach = [
      port.onMessage((message) => {
        void this.receive(message).catch(() => this.close())
      }),
      port.onClose(() => this.close())
    ]
  }

  /** Tracks an in-flight stream for responsive-time stall detection without adding idle polling. */
  beginStream(): () => void {
    if (this.closed) {
      return () => {}
    }
    this.activeStreams += 1
    this.stallWatch.arm(this.isInFlight)
    let ended = false
    return () => {
      if (ended) {
        return
      }
      ended = true
      this.activeStreams = Math.max(0, this.activeStreams - 1)
      this.stallWatch.sync(this.isInFlight)
    }
  }

  /** Resets the in-flight stall deadline when peer activity is observed outside RPC replies. */
  notePeerActivity(): void {
    if (!this.closed && this.isInFlight()) {
      this.stallWatch.reset(this.isInFlight)
    }
  }

  /** Triggers one immediate liveness probe (zero idle polling); fires `onStall` if the peer fails to reply. */
  probeLiveness(): void {
    if (!this.closed) {
      this.stallWatch.probeNow(() => !this.closed)
    }
  }

  private readonly isInFlight = (): boolean =>
    !this.closed && (this.activeTrackedCalls > 0 || this.activeStreams > 0)

  call(
    method: string,
    params?: unknown,
    signal?: AbortSignal,
    options?: { idleExempt?: boolean }
  ): Promise<unknown> {
    if (this.closed) {
      return Promise.reject(new Error('Quibo disconnected. Try again after it reconnects.'))
    }
    if (signal?.aborted) {
      return Promise.reject(cancelled())
    }
    const bucket = this.pendingBudget.tryAcquireOutgoing(method)
    if (bucket === null) {
      const channel = this.pendingBudget.bucketFor(method).key
      return Promise.reject(
        new Error(
          channel === DEFAULT_CHANNEL_BUCKET
            ? 'Too many usage requests. Try again when the current requests finish.'
            : `Too many ${channel} requests. Try again when the current requests finish.`
        )
      )
    }
    const id = String(this.nextId++)
    return new Promise((resolve, reject) => {
      const idleExempt = options?.idleExempt === true
      const call: Pending = { resolve, reject, bucket, ...(idleExempt ? { idleExempt: true } : {}) }
      this.pending.set(id, call)
      if (!idleExempt) {
        this.activeTrackedCalls += 1
        this.stallWatch.arm(this.isInFlight)
      }
      try {
        this.port.postMessage({ id, method, params })
      } catch (error) {
        this.pending.delete(id)
        this.activeTrackedCalls = Math.max(0, this.activeTrackedCalls - (idleExempt ? 0 : 1))
        this.pendingBudget.release(bucket)
        this.stallWatch.sync(this.isInFlight)
        reject(error instanceof Error ? error : new Error(String(error)))
        return
      }
      if (!signal) {
        return
      }
      const abort = (): void => {
        if (this.pending.get(id) !== call || call.settled) {
          return
        }
        // The credit stays held until the peer's reply arrives and is acknowledged.
        call.settled = true
        reject(cancelled())
        try {
          this.port.postMessage({ cancel: id })
        } catch {
          this.close()
        }
      }
      call.release = () => signal.removeEventListener('abort', abort)
      signal.addEventListener('abort', abort, { once: true })
    })
  }

  close(): void {
    if (this.closed) {
      return
    }
    this.closed = true
    this.stallWatch.clear()
    this.activeTrackedCalls = this.activeStreams = 0
    this.lifetime.abort()
    this.detach.forEach((detach) => detach())
    this.port.close()
    this.pending.forEach((call) => {
      call.release?.()
      call.reject(new Error('Quibo disconnected. Try again after it reconnects.'))
    })
    this.pending.clear()
    this.pendingBudget.clear()
    this.admitted.forEach((entry) => entry.state !== true && entry.state.abort())
    this.admitted.clear()
    this.admittedBudget.clear()
    this.onDisconnect()
  }

  private async receive(message: unknown): Promise<void> {
    if (this.closed) {
      return
    }
    const control = readRpcControlMessage(message)
    if (control !== null) {
      this.handleControl(control.kind, control.value)
      return
    }
    const response = this.validator.parseResponse(message)
    if (response !== null && !('_keepalive' in response)) {
      const call = this.pending.get(response.id)
      if (!call) {
        return
      }
      if (
        this.peerIncarnation !== undefined &&
        response._meta?.runtimeId !== this.peerIncarnation
      ) {
        this.close()
        return
      }
      this.pending.delete(response.id)
      this.activeTrackedCalls = Math.max(0, this.activeTrackedCalls - (call.idleExempt ? 0 : 1))
      this.pendingBudget.release(call.bucket)
      call.release?.()
      this.stallWatch.reset(this.isInFlight)
      this.port.postMessage({ ack: response.id })
      if (!call.settled) {
        if (response.ok) {
          call.resolve(response.result)
        } else {
          call.reject(
            Object.assign(new Error(response.error.message), { code: response.error.code })
          )
        }
      }
      return
    }
    const request = this.validator.parseRequest(message)
    const bucket =
      request === null || this.admitted.has(request.id)
        ? null
        : this.admittedBudget.tryAcquire(request.method)
    if (request === null || bucket === null) {
      this.close()
      return
    }
    this.stallWatch.reset(this.isInFlight)
    const cancel = new AbortController()
    this.admitted.set(request.id, { bucket, state: cancel })
    let reply
    try {
      if (!this.admittedBudget.takeRateCredit(bucket)) {
        throw new Error(`Too many ${bucket} requests. Try again shortly.`)
      }
      const result = await this.invoke(
        request.method,
        request.params,
        AbortSignal.any([this.lifetime.signal, cancel.signal])
      )
      reply = { id: request.id, ok: true, result, _meta: { runtimeId: this.incarnation } }
    } catch (error) {
      reply = {
        id: request.id,
        ok: false,
        error: {
          code: 'runtime_error',
          message: error instanceof Error ? error.message : 'Usage operation failed. Try again.'
        },
        _meta: { runtimeId: this.incarnation }
      }
    }
    if (!this.closed) {
      try {
        this.admitted.set(request.id, { bucket, state: true })
        this.port.postMessage(reply)
      } catch {
        this.close()
      }
    }
  }

  private handleControl(kind: 'ping' | 'pong' | 'ack' | 'cancel', value: string): void {
    if (kind === 'ping') {
      try {
        this.port.postMessage({ pong: value })
      } catch {
        this.close()
        return
      }
    } else if (kind === 'ack') {
      const entry = this.admitted.get(value)
      if (entry?.state !== true) {
        this.close()
        return
      }
      this.admitted.delete(value)
      this.admittedBudget.release(entry.bucket)
    } else if (kind === 'cancel') {
      const entry = this.admitted.get(value)
      if (entry && entry.state !== true) {
        entry.state.abort()
      }
    }
    this.stallWatch.reset(this.isInFlight)
  }
}

function cancelled(): Error {
  return Object.assign(new Error('The request was cancelled.'), { name: 'AbortError' })
}
