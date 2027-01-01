import { abortSignalReason } from '../../concurrency/abort-signal-reason'

export type RemoteRuntimeRequestReadyWaiter = {
  resolve: () => void
  reject: (error: Error) => void
}

export function waitForRemoteRuntimeRequestReady(
  waiters: Set<RemoteRuntimeRequestReadyWaiter>,
  signal?: AbortSignal
): Promise<void> {
  if (signal?.aborted) {
    return Promise.reject(abortSignalReason(signal))
  }
  return new Promise<void>((resolve, reject) => {
    let waiter!: RemoteRuntimeRequestReadyWaiter
    const remove = (): void => {
      waiters.delete(waiter)
      signal?.removeEventListener('abort', onAbort)
    }
    const onAbort = (): void => {
      remove()
      reject(abortSignalReason(signal!))
    }
    waiter = {
      resolve: () => {
        remove()
        resolve()
      },
      reject: (error) => {
        remove()
        reject(error)
      }
    }
    waiters.add(waiter)
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) {
      onAbort()
    }
  })
}

/** The socket is ready: its waiters go, then `onReady` hears it whatever request opened it. */
export function resolveRemoteRuntimeRequestReadyWaiters(
  waiters: Set<RemoteRuntimeRequestReadyWaiter>,
  onReady?: () => void
): void {
  const list = [...waiters]
  waiters.clear()
  for (const waiter of list) {
    waiter.resolve()
  }
  onReady?.()
}

export function rejectRemoteRuntimeRequestReadyWaiters(
  waiters: Set<RemoteRuntimeRequestReadyWaiter>,
  error: Error
): void {
  const list = [...waiters]
  waiters.clear()
  for (const waiter of list) {
    waiter.reject(error)
  }
}
