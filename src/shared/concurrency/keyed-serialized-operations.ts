/** Queue tails never reject; operation failures propagate only to their enqueuer. */
export function runKeyedSerializedOperation<T>(
  queues: Map<string, Promise<void>>,
  key: string,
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

/** Background work yields to pending user operations and can check for newer ones before writing. */
export function createGuardedOperationQueue(): {
  run: <T>(operation: () => Promise<T>) => Promise<T>
  runIfIdle: <T>(operation: (stillIdle: () => boolean) => Promise<T>) => Promise<T | undefined>
  isIdle: () => boolean
} {
  const queues = new Map<string, Promise<void>>()
  const key = 'operations'
  const run = <T>(operation: () => Promise<T>) =>
    runKeyedSerializedOperation(queues, key, operation)
  return {
    run,
    isIdle: () => !queues.has(key),
    runIfIdle: (operation) => {
      if (queues.has(key)) {
        return Promise.resolve(undefined)
      }
      const result = run(() => operation(() => queues.get(key) === tail))
      const tail = queues.get(key)
      return result
    }
  }
}
