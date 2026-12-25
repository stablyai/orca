/** Timeouts and rejections both resolve fallback; callers needing the distinction must handle rejection before passing the promise. */
export function withTimeout<T>(promise: Promise<T>, timeoutMs: number, fallback: T): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | null = null
  return new Promise<T>((resolve) => {
    timeout = setTimeout(() => resolve(fallback), timeoutMs)
    promise.then(
      (value) => resolve(value),
      () => resolve(fallback)
    )
  }).finally(() => {
    if (timeout) {
      clearTimeout(timeout)
    }
  })
}

export function withTimeoutResult<T>(
  promise: Promise<T>,
  timeoutMs: number
): Promise<{ ok: true; value: T } | { ok: false }> {
  return withTimeout(
    promise.then((value) => ({ ok: true, value }) as const),
    timeoutMs,
    { ok: false }
  )
}

export function awaitWithinDeadline<T>(
  promise: Promise<T>,
  deadline: number,
  now: () => number
): Promise<{ ok: true; value: T } | { ok: false }> {
  const ms = deadline - now()
  if (ms <= 0) {
    void promise.catch(() => undefined)
    return Promise.resolve({ ok: false })
  }
  return withTimeoutResult(promise, ms)
}
