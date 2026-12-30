// Why: large IPC/RPC collections must not start every operation at once.
export function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const workerCount = concurrencyWorkerCount(limit, items.length)
  if (items.length <= workerCount) {
    return Promise.all(items.map((item, index) => startWorker(fn, item, index)))
  }

  const results: R[] = []
  let nextIndex = 0
  return Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const index = nextIndex
        nextIndex += 1
        results[index] = await fn(items[index], index)
      }
    })
  ).then(() => results)
}

export function mapSettledWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<PromiseSettledResult<R>[]> {
  return mapWithConcurrency(items, limit, async (item, index): Promise<PromiseSettledResult<R>> => {
    try {
      return { status: 'fulfilled', value: await fn(item, index) }
    } catch (reason) {
      return { status: 'rejected', reason }
    }
  })
}

/** Stop starting items after the first failure, and settle in-flight ones before rejecting with it. */
export async function mapWithConcurrencyUntilFailure<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>
): Promise<R[]> {
  const results: R[] = []
  const failures: unknown[] = []
  let nextIndex = 0
  await Promise.all(
    Array.from({ length: concurrencyWorkerCount(limit, items.length) }, async () => {
      while (failures.length === 0 && nextIndex < items.length) {
        const index = nextIndex
        nextIndex += 1
        try {
          results[index] = await fn(items[index], index)
        } catch (error) {
          failures.push(error)
        }
      }
    })
  )
  if (failures.length > 0) {
    throw failures[0]
  }
  return results
}

/** Wait for every started promise, then reject with the first rejection observed, as Promise.all would. */
export async function settleAllOrThrowFirst<T>(promises: readonly Promise<T>[]): Promise<T[]> {
  // Why record in catch: allSettled reports in input order, but Promise.all rejects with the earliest failure.
  const failures: unknown[] = []
  const settled = await Promise.allSettled(
    promises.map((promise) =>
      promise.catch((reason: unknown) => {
        failures.push(reason)
        throw reason
      })
    )
  )
  if (failures.length > 0) {
    throw failures[0]
  }
  // No failures, so every result is fulfilled and the order matches the input.
  const values: T[] = []
  for (const result of settled) {
    if (result.status === 'fulfilled') {
      values.push(result.value)
    }
  }
  return values
}

export function forEachWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<void>
): Promise<void> {
  const workerCount = concurrencyWorkerCount(limit, items.length)
  if (items.length <= workerCount) {
    return Promise.all(items.map((item, index) => startWorker(fn, item, index))).then(
      () => undefined
    )
  }

  let nextIndex = 0
  return Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const index = nextIndex
        nextIndex += 1
        await fn(items[index], index)
      }
    })
  ).then(() => undefined)
}

/** Each free worker takes the next item of the key with the fewest running (breaking ties
 * round-robin), so a key whose items never settle holds at most its share of workers while other
 * keys still have work. */
export function forEachFairlyWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  keyOf: (item: T) => string,
  fn: (item: T) => Promise<void>
): Promise<void> {
  const groups = new Map<string, { queued: { value: T }[]; running: number }>()
  for (const item of items) {
    const key = keyOf(item)
    const group = groups.get(key) ?? { queued: [], running: 0 }
    group.queued.push({ value: item })
    groups.set(key, group)
  }
  const groupList = Array.from(groups.values())
  let nextGroupIndex = 0
  const nextGroup = () => {
    let bestIndex = -1
    let bestGroup: { queued: { value: T }[]; running: number } | undefined
    for (let offset = 0; offset < groupList.length; offset += 1) {
      const index = (nextGroupIndex + offset) % groupList.length
      const group = groupList[index]
      if (group.queued.length > 0 && (!bestGroup || group.running < bestGroup.running)) {
        bestIndex = index
        bestGroup = group
      }
    }
    if (!bestGroup) {
      return undefined
    }
    nextGroupIndex = (bestIndex + 1) % groupList.length
    return bestGroup
  }
  return Promise.all(
    Array.from({ length: concurrencyWorkerCount(limit, items.length) }, async () => {
      for (let group = nextGroup(); group; group = nextGroup()) {
        const entry = group.queued.shift()
        if (!entry) {
          continue
        }
        group.running += 1
        try {
          await fn(entry.value)
        } finally {
          group.running -= 1
        }
      }
    })
  ).then(() => undefined)
}

// Why: a worker that throws before returning must reject like the queued path; an async wrapper
// would cost an extra promise per item.
function startWorker<T, R>(
  fn: (item: T, index: number) => Promise<R>,
  item: T,
  index: number
): Promise<R> {
  try {
    return fn(item, index)
  } catch (error) {
    return Promise.reject(error)
  }
}

function concurrencyWorkerCount(limit: number, itemCount: number): number {
  const normalizedLimit =
    limit === Number.POSITIVE_INFINITY ? itemCount : Number.isFinite(limit) ? Math.floor(limit) : 1
  return Math.max(1, Math.min(normalizedLimit, itemCount))
}
