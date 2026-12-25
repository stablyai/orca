import { MAX_TIMER_DELAY_MS, isSafeTimerDelayMs } from '../../../shared/concurrency/timer-delay'
import { prepareJsonRpcPayload, type JsonRpcResponse } from '../wire/protocol'
import type { RelayLink } from './relay-link'

type PendingRequest = {
  resolve: (result: unknown) => void
  reject: (error: Error) => void
  timer: ReturnType<typeof setTimeout>
}

const DEFAULT_REQUEST_TIMEOUT_MS = 30_000

/** Requests this guest makes of the host, each waiting for its response or its timeout. */
export class OutboundRequests {
  private readonly pending = new Map<number, PendingRequest>()
  private nextRequestId = 1

  constructor(private readonly link: Pick<RelayLink, 'isClosed' | 'send'>) {}

  send(
    method: string,
    params?: Record<string, unknown>,
    timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS
  ): Promise<unknown> {
    if (this.link.isClosed) {
      return Promise.reject(new Error('Relay client is not connected'))
    }
    if (!isSafeTimerDelayMs(timeoutMs)) {
      return Promise.reject(
        new Error(`Request timeout must be an integer between 0 and ${MAX_TIMER_DELAY_MS}ms`)
      )
    }
    const id = this.nextRequestId++
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id)
        reject(new Error(`Request "${method}" timed out after ${timeoutMs}ms`))
      }, timeoutMs)
      this.pending.set(id, { resolve, reject, timer })
      const payload = prepareJsonRpcPayload({ jsonrpc: '2.0', id, method, params })
      if (!this.link.send(payload, 'control')) {
        clearTimeout(timer)
        this.pending.delete(id)
        reject(new Error(`Request "${method}" exceeded the relay control transport capacity`))
      }
    })
  }

  settle(response: JsonRpcResponse): void {
    const pending = this.pending.get(response.id)
    if (!pending) {
      return
    }
    clearTimeout(pending.timer)
    this.pending.delete(response.id)
    if (response.error) {
      const { message, code, data } = response.error
      pending.reject(Object.assign(new Error(message), { code, data }))
      return
    }
    pending.resolve(response.result)
  }

  rejectAll(reason: string): void {
    for (const { timer, reject } of this.pending.values()) {
      clearTimeout(timer)
      reject(new Error(reason))
    }
    this.pending.clear()
  }
}
