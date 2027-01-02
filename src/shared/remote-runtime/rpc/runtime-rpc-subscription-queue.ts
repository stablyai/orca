import { abortSignalReason, throwIfSignalAborted } from '../../concurrency/abort-signal-reason'
import {
  isInnerRepoStatusRead,
  isQueuedSubscriptionRead,
  type RuntimeRpcCallQueuePool
} from './runtime-rpc-call-queue'

// Counted from a read's turn: its window's own limit also counts the wait.
const INNER_REPO_READ_TIMEOUT_MS = 15_000

export function enqueueRuntimeSubscription<T>(
  pool: RuntimeRpcCallQueuePool,
  selector: string,
  method: string,
  params: unknown,
  open: (complete: () => void) => Promise<T>,
  close: (handle: T) => void,
  signal?: AbortSignal,
  retainedBytes = 0,
  onTimeout?: (error: { code: string; message: string }) => void
): Promise<T> {
  if (!isQueuedSubscriptionRead(method, params)) {
    return pool.enqueue(selector, method, () => open(() => {}), retainedBytes, signal, params)
  }
  const setup = Promise.withResolvers<T>()
  const completion = Promise.withResolvers<void>()
  let handle: T | undefined
  let completed = false
  let deadline: ReturnType<typeof setTimeout> | undefined
  const closeHandle = (value: T): void => {
    try {
      close(value)
    } catch {
      // Terminal cleanup must still release admission if transport close throws.
    }
  }
  const complete = (): void => {
    if (completed) {
      return
    }
    completed = true
    clearTimeout(deadline)
    completion.resolve()
    if (handle !== undefined) {
      const terminalHandle = handle
      queueMicrotask(() => closeHandle(terminalHandle))
    }
  }
  const onAbort = (): void => {
    complete()
    if (signal) {
      setup.reject(abortSignalReason(signal))
    }
  }
  signal?.addEventListener('abort', onAbort, { once: true })
  void pool
    .enqueue(
      selector,
      method,
      async () => {
        if (!completed && isInnerRepoStatusRead(method, params)) {
          deadline = setTimeout(() => {
            onTimeout?.({
              code: 'runtime_timeout',
              message: `Runtime request timed out before ${method} completed`
            })
            complete()
          }, INNER_REPO_READ_TIMEOUT_MS)
        }
        void Promise.resolve()
          .then(() => {
            // Abort can land between admission and this microtask; never open a canceled transport.
            throwIfSignalAborted(signal)
            return open(complete)
          })
          .then(
            (opened) => {
              handle = opened
              if (completed) {
                closeHandle(opened)
              }
              setup.resolve(opened)
            },
            (error) => {
              setup.reject(error)
              complete()
            }
          )
        await completion.promise
      },
      retainedBytes,
      signal,
      params
    )
    .catch(setup.reject)
    .finally(() => {
      signal?.removeEventListener('abort', onAbort)
    })
  return setup.promise
}
