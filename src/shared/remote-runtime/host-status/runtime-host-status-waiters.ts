import {
  runtimeHostStatusTimeout,
  type RuntimeHostStatusResponse,
  type RuntimeHostStatusSnapshot
} from './runtime-host-status'

const REQUEST_TIMEOUT_MS = 15_000

type Waiter = {
  resolve: (response: RuntimeHostStatusResponse) => void
  cleanup: () => void
  send: boolean
  recheck?: () => void
}

export class RuntimeHostStatusWaiters {
  private readonly pending = new Set<Waiter>()

  get size(): number {
    return this.pending.size
  }

  wait(
    options: { signal?: AbortSignal; timeoutMs?: number; force?: true | 'send' },
    joined: boolean,
    read: () => RuntimeHostStatusSnapshot,
    onEmpty: () => void
  ): Promise<RuntimeHostStatusResponse> {
    return new Promise<RuntimeHostStatusResponse>((resolve, reject) => {
      const release = (): void => {
        waiter.cleanup()
        this.pending.delete(waiter)
        if (!this.pending.size) {
          onEmpty()
        }
      }
      const abort = (): void => {
        release()
        reject(options.signal?.reason)
      }
      const timeout = (): void => {
        release()
        resolve(runtimeHostStatusTimeout(read().transport))
      }
      let timer = setTimeout(timeout, options.timeoutMs ?? REQUEST_TIMEOUT_MS)
      const waiter: Waiter = {
        send: options.force === 'send',
        resolve,
        cleanup: () => {
          clearTimeout(timer)
          options.signal?.removeEventListener('abort', abort)
        }
      }
      if (waiter.send && joined && options.timeoutMs === undefined) {
        waiter.recheck = () => {
          clearTimeout(timer)
          timer = setTimeout(timeout, REQUEST_TIMEOUT_MS)
          delete waiter.recheck
        }
      }
      this.pending.add(waiter)
      options.signal?.addEventListener('abort', abort, { once: true })
    })
  }

  // A send can request a follow-up without delaying the original readers.
  recheckSends(response: RuntimeHostStatusResponse): boolean {
    for (const waiter of this.pending) {
      if (waiter.send) {
        waiter.recheck?.()
      } else {
        waiter.cleanup()
        this.pending.delete(waiter)
        waiter.resolve(response)
      }
    }
    return this.pending.size > 0
  }

  settle(result: RuntimeHostStatusResponse): void {
    for (const waiter of this.pending) {
      waiter.cleanup()
      waiter.resolve(result)
    }
    this.pending.clear()
  }
}
