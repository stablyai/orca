import { sharedPromiseSettlementWaiters } from './promise-settlement-waiters'

const normalizedAbortReasons = new WeakMap<AbortSignal, Error>()

export function abortSignalReason(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) {
    return signal.reason
  }
  let reason = normalizedAbortReasons.get(signal)
  if (!reason) {
    reason = Object.assign(new Error('The operation was aborted.'), { name: 'AbortError' })
    normalizedAbortReasons.set(signal, reason)
  }
  return reason
}

/** The signal's own reason, thrown: the abort itself, not a failure it raced. */
export function isAbortSignalReason(signal: AbortSignal | undefined, error: unknown): boolean {
  return signal?.aborted === true && error === abortSignalReason(signal)
}

export function throwIfSignalAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw abortSignalReason(signal)
  }
}

export function waitForPromiseWithSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) {
    return promise
  }
  return sharedPromiseSettlementWaiters(promise).wait({
    signal,
    deferSettled: true,
    createAbortError: () => abortSignalReason(signal)
  })
}

/** Waits for `promise`, allowing up to `graceMs` after `signal` aborts before rejecting. */
export function waitForPromiseWithAbortGrace<T>(
  promise: Promise<T>,
  signal: AbortSignal | undefined,
  graceMs: number
): Promise<T> {
  if (!signal || graceMs <= 0) {
    return waitForPromiseWithSignal(promise, signal)
  }
  const delayedAbort = new AbortController()
  let graceTimer: ReturnType<typeof setTimeout> | null = null
  const onAbort = (): void => {
    if (graceTimer !== null) {
      return
    }
    graceTimer = setTimeout(() => {
      graceTimer = null
      delayedAbort.abort(abortSignalReason(signal))
    }, graceMs)
  }
  if (signal.aborted) {
    onAbort()
  } else {
    signal.addEventListener('abort', onAbort, { once: true })
  }
  return waitForPromiseWithSignal(promise, delayedAbort.signal).finally(() => {
    signal.removeEventListener('abort', onAbort)
    if (graceTimer !== null) {
      clearTimeout(graceTimer)
      graceTimer = null
    }
  })
}
