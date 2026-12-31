import { AsyncLocalStorage } from 'node:async_hooks'
import { RUNTIME_RPC_CALL_IN_PARTS_METHOD } from '../rpc/runtime-rpc-staged-reply'

const observations = new AsyncLocalStorage<RpcDispatchObservation>()

export class RpcDispatchObservation {
  queuedAt?: number
  dequeuedAt?: number
  sentAt?: number
  requestId?: string
  private settled = false

  constructor(readonly method: string) {}

  async observe<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await observations.run(this, run)
    } finally {
      this.settled = true
    }
  }

  reset(): void {
    this.sentAt = this.requestId = undefined
  }

  wrapQueued<T>(run: () => Promise<T>): () => Promise<T> {
    this.queuedAt = performance.now()
    return () => {
      this.dequeuedAt = performance.now()
      return observations.run(this, run)
    }
  }

  readonly dispatched = (method: string, id: string): void => {
    if (!this.settled && (method === this.method || method === RUNTIME_RPC_CALL_IN_PARTS_METHOD)) {
      this.sentAt = performance.now()
      this.requestId = id
    }
  }
}

/** Capture before handing work to another request's queue or shared socket callback. */
export const captureRpcDispatchScope = () => observations.getStore()
export const captureRpcDispatchObserver = () => observations.getStore()?.dispatched
