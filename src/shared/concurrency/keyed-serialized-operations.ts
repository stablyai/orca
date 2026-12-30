type KeyedSerializedQueues<K> = {
  get: (key: K) => Promise<void> | undefined
  set: (key: K, tail: Promise<void>) => unknown
  delete: (key: K) => boolean
}

/** Queue tails never reject; operation failures propagate only to their enqueuer. */
export function runKeyedSerializedOperation<K, T>(
  queues: KeyedSerializedQueues<K>,
  key: K,
  operation: () => Promise<T>
): Promise<T> {
  const previous = queues.get(key) ?? Promise.resolve()
  const current = previous.then(operation)
  const queued = current.then(
    () => undefined,
    () => undefined
  )
  queues.set(key, queued)

  const clear = (): void => {
    if (queues.get(key) === queued) {
      queues.delete(key)
    }
  }
  queued.then(clear, clear)
  return current
}

export function getKeyedSerializedQueueTail(
  queues: Map<string, Promise<void>>,
  key: string
): Promise<void> {
  return queues.get(key) ?? Promise.resolve()
}

/** Await a serialized promise tail until no newer operation has chained onto it. */
export async function drainSerializedPromiseQueue(readTail: () => Promise<unknown>): Promise<void> {
  let current: Promise<unknown>
  do {
    current = readTail()
    await current.catch(() => undefined)
  } while (readTail() !== current)
}
