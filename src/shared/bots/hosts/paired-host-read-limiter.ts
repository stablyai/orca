// Bounded FIFO read pool for paired hosts (priority lane + cancellation) and geometric wave batcher.

export const PAIRED_READS_AT_ONCE = 4

export type PairedHostReadOptions = {
  priority?: boolean
  wanted?: () => boolean
}

export type PairedHostReadLimiter = {
  run<T>(task: () => Promise<T>, options?: { priority?: boolean; wanted?: undefined }): Promise<T>
  run<T>(
    task: () => Promise<T>,
    options: { priority?: boolean; wanted: () => boolean }
  ): Promise<T | undefined>
  run<T>(task: () => Promise<T>, options?: PairedHostReadOptions): Promise<T | undefined>
  active(): number
  pending(): number
  pendingPriority(): number
}

type Waiter = { wanted?: () => boolean; start: () => void; cancel: () => void }

export function createPairedHostReadLimiter(
  maxConcurrent: number = PAIRED_READS_AT_ONCE
): PairedHostReadLimiter {
  const limit = Math.max(1, Math.floor(maxConcurrent))
  let running = 0
  const priorityQueue: Waiter[] = []
  const normalQueue: Waiter[] = []

  const release = (): void => {
    while (true) {
      const next = priorityQueue.shift() ?? normalQueue.shift()
      if (!next) {
        running -= 1
        return
      }
      if (next.wanted && !next.wanted()) {
        next.cancel()
        continue
      }
      // Hand the slot straight to the next waiter so the active count never overshoots.
      next.start()
      return
    }
  }

  function run<T>(
    task: () => Promise<T>,
    options?: { priority?: boolean; wanted?: undefined }
  ): Promise<T>
  function run<T>(
    task: () => Promise<T>,
    options: { priority?: boolean; wanted: () => boolean }
  ): Promise<T | undefined>
  function run<T>(task: () => Promise<T>, options?: PairedHostReadOptions): Promise<T | undefined>
  async function run<T>(
    task: () => Promise<T>,
    options?: PairedHostReadOptions
  ): Promise<T | undefined> {
    if (options?.wanted && !options.wanted()) {
      return undefined
    }
    const acquired =
      running < limit
        ? ((running += 1), true)
        : await new Promise<boolean>((resolve) => {
            const waiter: Waiter = {
              wanted: options?.wanted,
              start: () => resolve(true),
              cancel: () => resolve(false)
            }
            ;(options?.priority ? priorityQueue : normalQueue).push(waiter)
          })
    if (!acquired) {
      return undefined
    }
    try {
      return options?.wanted && !options.wanted() ? undefined : await task()
    } finally {
      release()
    }
  }

  return {
    run,
    active: () => running,
    pending: () => priorityQueue.length + normalQueue.length,
    pendingPriority: () => priorityQueue.length
  }
}

export type ColdBatchCoalescer = {
  noteArrival(inFlight: number, count?: number): void
  drain(): void
  reset(): void
}

export function createColdBatchCoalescer(options: {
  onFlush: () => void
  initialWave?: number
  firstPaintMs?: number
}): ColdBatchCoalescer {
  const initialWave = Math.max(1, Math.floor(options.initialWave ?? PAIRED_READS_AT_ONCE))
  const firstPaintMs = Math.max(0, options.firstPaintMs ?? 150)
  let arrived = 0
  let unflushed = 0
  let nextWave = initialWave
  let firstPainted = false
  let timer: ReturnType<typeof setTimeout> | null = null

  const clearTimer = (): void => {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  const flush = (): void => {
    clearTimer()
    if (unflushed === 0) {
      return
    }
    unflushed = 0
    firstPainted = true
    while (arrived >= nextWave) {
      nextWave *= 2
    }
    options.onFlush()
  }

  return {
    noteArrival(inFlight, count = 1) {
      if (count > 0) {
        arrived += count
        unflushed += count
      }
      if (inFlight <= 0 || arrived >= nextWave) {
        flush()
      } else if (!firstPainted && unflushed > 0 && timer === null) {
        timer = setTimeout(() => {
          timer = null
          flush()
        }, firstPaintMs)
      }
    },
    drain: flush,
    reset() {
      clearTimer()
      arrived = 0
      unflushed = 0
      nextWave = initialWave
      firstPainted = false
    }
  }
}
