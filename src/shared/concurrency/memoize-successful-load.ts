export type MemoizedLoad<T> = (() => Promise<T>) & {
  /** The load under way or done, without starting one; null before the first call or after a failure. */
  peek: () => Promise<T> | null
}

/** Shares one load across callers; a rejection is dropped so the next call loads again instead of replaying it. */
export function memoizeSuccessfulLoad<T>(load: () => Promise<T>): MemoizedLoad<T> {
  let cached: Promise<T> | null = null
  const get = (): Promise<T> => {
    if (!cached) {
      cached = load().catch((error: unknown) => {
        cached = null
        throw error
      })
    }
    return cached
  }
  return Object.assign(get, { peek: () => cached })
}
