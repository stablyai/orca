/** A function is read whenever a permit frees, so a queued waiter can be promoted. */
type Priority = number | (() => number)

type Waiter = {
  priority: Priority
  sequence: number
  resolve: (release: () => void) => void
  signal?: AbortSignal
  onAbort?: () => void
  previous?: Waiter
  next?: Waiter
}
type Bucket = { first?: Waiter; last?: Waiter }

export class PrioritySemaphore {
  private available: number
  private readonly buckets = new Map<number, Bucket>()
  private readonly dynamic = new Set<Waiter>()
  private sequence = 0
  private queued = 0

  constructor(concurrency: number) {
    this.available = concurrency
  }

  get pendingCount(): number {
    return this.queued
  }

  /** Takes a free permit synchronously, or returns null without queueing. */
  tryAcquire(): (() => void) | null {
    if (this.available === 0) {
      return null
    }
    this.available--
    return this.permit()
  }

  acquire(priority: Priority, signal?: AbortSignal): Promise<() => void> {
    if (signal?.aborted) {
      return Promise.reject(signal.reason)
    }
    if (this.available > 0) {
      this.available--
      return Promise.resolve(this.permit())
    }
    return new Promise<() => void>((resolve, reject) => {
      const waiter: Waiter = { priority, sequence: this.sequence++, resolve, signal }
      if (typeof priority === 'number') {
        let bucket = this.buckets.get(priority)
        if (!bucket) {
          bucket = {}
          this.buckets.set(priority, bucket)
        }
        waiter.previous = bucket.last
        if (bucket.last) {
          bucket.last.next = waiter
        } else {
          bucket.first = waiter
        }
        bucket.last = waiter
      } else {
        this.dynamic.add(waiter)
      }
      this.queued++
      if (signal) {
        waiter.onAbort = () => {
          this.remove(waiter)
          reject(signal.reason)
        }
        signal.addEventListener('abort', waiter.onAbort, { once: true })
      }
    })
  }

  private permit(): () => void {
    let released = false
    return () => {
      if (!released) {
        released = true
        this.release()
      }
    }
  }

  private remove(waiter: Waiter): void {
    if (typeof waiter.priority === 'number') {
      const bucket = this.buckets.get(waiter.priority)
      if (bucket) {
        if (waiter.previous) {
          waiter.previous.next = waiter.next
        } else {
          bucket.first = waiter.next
        }
        if (waiter.next) {
          waiter.next.previous = waiter.previous
        } else {
          bucket.last = waiter.previous
        }
        if (!bucket.first) {
          this.buckets.delete(waiter.priority)
        }
      }
    } else {
      this.dynamic.delete(waiter)
    }
    waiter.previous = waiter.next = undefined
    if (waiter.signal && waiter.onAbort) {
      waiter.signal.removeEventListener('abort', waiter.onAbort)
    }
    this.queued--
  }

  private release(): void {
    let best: Waiter | undefined
    let bestRank = Infinity
    const consider = (waiter: Waiter, rank: number): void => {
      if (!best || rank < bestRank || (rank === bestRank && waiter.sequence < best.sequence)) {
        best = waiter
        bestRank = rank
      }
    }
    // Fixed priorities compare bucket heads, never every equal-priority waiter.
    for (const [priority, bucket] of this.buckets) {
      if (bucket.first) {
        consider(bucket.first, priority)
      }
    }
    for (const waiter of this.dynamic) {
      if (typeof waiter.priority === 'function') {
        consider(waiter, waiter.priority())
      }
    }
    if (!best) {
      this.available++
      return
    }
    this.remove(best)
    best.resolve(this.permit())
  }
}
