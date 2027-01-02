import {
  BackendRpcChannelBudget,
  BackendRpcStallWatch,
  readRpcControlMessage,
  type BackendPortRpcCallOptions
} from './backend-port-rpc-limits'
import { BackendRpcOutgoing } from './backend-port-rpc-outgoing'
import {
  lightweightBackendPortRpcValidator,
  type BackendPort,
  type BackendPortRpcCoreOptions,
  type BackendPortRpcValidator
} from './backend-port-rpc-validator'

export type {
  BackendChannelLimits,
  BackendPortRpcCallOptions,
  BackendPortRpcOptions
} from './backend-port-rpc-limits'
export {
  lightweightBackendPortRpcValidator,
  type BackendPort,
  type BackendPortRpcCoreOptions,
  type BackendPortRpcValidator
} from './backend-port-rpc-validator'

type Admitted = { bucket: string; state: AbortController | true }

/** Responses retain a credit until consumed, bounding a slow document's native port queue. */
export class BackendPortRpcCore {
  private readonly outgoing: BackendRpcOutgoing
  private readonly admitted = new Map<string, Admitted>()
  private readonly admittedBudget: BackendRpcChannelBudget
  private readonly stallWatch: BackendRpcStallWatch
  private readonly validator: BackendPortRpcValidator
  private readonly lifetime = new AbortController()
  private activeStreams = 0
  private nextPingId = 1
  private closed = false
  private readonly detach: (() => void)[]

  constructor(
    private readonly port: BackendPort,
    private readonly incarnation: string,
    private readonly invoke: (
      method: string,
      params: unknown,
      signal: AbortSignal,
      connection: AbortSignal,
      ports?: { close(): void }[]
    ) => Promise<unknown>,
    private readonly onDisconnect: () => void = () => {},
    /** A reply from any other backend incarnation means this port outlived its owner. */
    private readonly peerIncarnation?: string,
    options?: BackendPortRpcCoreOptions
  ) {
    this.validator = options?.validator ?? lightweightBackendPortRpcValidator
    this.admittedBudget = new BackendRpcChannelBudget(options?.limits)
    this.stallWatch = new BackendRpcStallWatch(
      options?.stallTimeoutMs,
      options?.probeTimeoutMs,
      () => this.port.postMessage({ ping: String(this.nextPingId++) }),
      options?.onStall
    )
    this.outgoing = new BackendRpcOutgoing(this.port, options?.limits, {
      isClosed: () => this.closed,
      onClose: () => this.close(),
      onTrackedAdded: () => this.stallWatch.arm(this.isInFlight),
      onTrackedRemoved: () => this.stallWatch.sync(this.isInFlight),
      onReplySettled: () => this.stallWatch.reset(this.isInFlight)
    })
    this.detach = [
      port.onMessage((message, ports) => {
        const received = this.receive(message, ports).catch(() => this.close())
        if (ports?.length) {
          void received.finally(() => {
            for (const port of ports) {
              port.close()
            }
          })
        }
      }),
      port.onClose(() => this.close())
    ]
  }

  get connectionSignal(): AbortSignal {
    return this.lifetime.signal
  }

  get pendingCount(): number {
    return this.outgoing.pendingCount
  }

  get waitingCount(): number {
    return this.outgoing.waitingCount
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
    !this.closed && (this.outgoing.activeTrackedCalls > 0 || this.activeStreams > 0)

  call(
    method: string,
    params?: unknown,
    signal?: AbortSignal,
    options?: BackendPortRpcCallOptions
  ): Promise<unknown> {
    return this.outgoing.call(method, params, signal, options)
  }

  close(): void {
    if (this.closed) {
      return
    }
    this.closed = true
    this.stallWatch.clear()
    this.activeStreams = 0
    this.lifetime.abort()
    this.detach.forEach((detach) => detach())
    this.port.close()
    this.outgoing.close()
    this.admitted.forEach((entry) => entry.state !== true && entry.state.abort())
    this.admitted.clear()
    this.admittedBudget.clear()
    this.onDisconnect()
  }

  private async receive(message: unknown, ports?: { close(): void }[]): Promise<void> {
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
      this.outgoing.handleResponse(response, this.peerIncarnation)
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
        AbortSignal.any([this.lifetime.signal, cancel.signal]),
        this.lifetime.signal,
        ports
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
