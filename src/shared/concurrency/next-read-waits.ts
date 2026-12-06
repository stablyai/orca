// Waits for a read's list, at most `capMs`: a caller that needs the list waits for that list alone,
// not for the rest of the read, so one slow step after it never holds the caller.
export class NextReadWaits {
  // Waiting on the read under way, whose list isn't applied yet; null when none is.
  private current: Set<() => void> | null = null
  // Waiting on a read that hasn't started.
  private later = new Set<() => void>()

  constructor(private readonly capMs: number) {}

  /** Number of active waiters currently retained across the in-flight and next-read queues. */
  get waiterCount(): number {
    return (this.current?.size ?? 0) + this.later.size
  }

  /** A read starts; call what it returns once its list is applied: it answers who waits on it. */
  reading(): () => void {
    const mine = this.later
    this.later = new Set()
    this.current = mine
    return () => {
      if (this.current === mine) {
        this.current = null
      }
      for (const resolve of mine) {
        resolve()
      }
      mine.clear()
    }
  }

  /** Whether a read has started whose list isn't applied yet. */
  listing(): boolean {
    return this.current !== null
  }

  /** No read is running or queued: nobody waits on a list no read will bring. */
  idle(): void {
    const current = this.current
    this.current = null
    const later = this.later
    this.later = new Set()
    if (current) {
      for (const resolve of current) {
        resolve()
      }
      current.clear()
    }
    for (const resolve of later) {
      resolve()
    }
    later.clear()
  }

  /** Settles once the read under way has its list (or, `later`, a read started after now), or after
   *  `capMs`. */
  next(later: boolean): Promise<void> {
    return new Promise((resolve) => {
      const bucket = later || !this.current ? this.later : this.current
      const done = () => {
        clearTimeout(timer)
        bucket.delete(done)
        resolve()
      }
      const timer = setTimeout(done, this.capMs)
      bucket.add(done)
    })
  }
}
