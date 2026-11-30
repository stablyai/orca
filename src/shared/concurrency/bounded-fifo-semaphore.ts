type Release = () => void
type Waiter = (release: Release) => void

/** FIFO admission with a bounded waiting set. Withdrawal and handoff each touch one waiter. */
export class BoundedFifoSemaphore {
  private readonly waiting = new Set<Waiter>()
  private active = 0

  constructor(
    private readonly maxActive: number,
    private readonly maxWaiting: number
  ) {}

  acquire(signal: AbortSignal): Promise<Release | null> {
    if (signal.aborted) {
      return Promise.resolve(null)
    }
    if (this.active < this.maxActive) {
      this.active += 1
      return Promise.resolve(this.permit())
    }
    if (this.waiting.size >= this.maxWaiting) {
      return Promise.resolve(null)
    }
    return new Promise((resolve) => {
      const cancelled = () => {
        if (this.waiting.delete(admit)) {
          resolve(null)
        }
      }
      const admit: Waiter = (release) => {
        signal.removeEventListener('abort', cancelled)
        resolve(release)
      }
      this.waiting.add(admit)
      signal.addEventListener('abort', cancelled, { once: true })
    })
  }

  private permit(): Release {
    let released = false
    return () => {
      if (released) {
        return
      }
      released = true
      const next = this.waiting.values().next()
      if (next.done) {
        this.active -= 1
        return
      }
      this.waiting.delete(next.value)
      next.value(this.permit())
    }
  }
}
