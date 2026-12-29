import type { LabSpeed } from '../scenarios/lab-contract.ts'

type Sleeper = { remaining: number; wake: () => void }

const TICK_MS = 16
/** A sleep this long only ends by hand. */
export const NEVER_MS = Number.POSITIVE_INFINITY

/** Simulated time: every pause in a script goes through here, so speed, pause and step apply to all. */
export class LabClock {
  speed: LabSpeed = 1
  paused = false
  /** Overrides `speed` while history is built, so a speed picked meanwhile is kept. */
  catchingUp = false
  #sleepers = new Set<Sleeper>()
  #timer: NodeJS.Timeout | null = null
  #last = 0

  get instant(): boolean {
    return this.catchingUp || this.speed === 'instant'
  }

  sleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted || (this.instant && !this.paused && ms !== NEVER_MS)) {
      return Promise.resolve()
    }
    return new Promise((resolve) => {
      const sleeper: Sleeper = {
        remaining: ms,
        wake: () => {
          this.#sleepers.delete(sleeper)
          signal?.removeEventListener('abort', sleeper.wake)
          resolve()
        }
      }
      this.#sleepers.add(sleeper)
      signal?.addEventListener('abort', sleeper.wake, { once: true })
      this.#run()
    })
  }

  setSpeed(speed: LabSpeed): void {
    this.speed = speed
  }

  setPaused(paused: boolean): void {
    this.paused = paused
    this.#last = performance.now()
    this.#run()
  }

  /** While paused, jumps to the next thing due. */
  step(): void {
    const due = Math.min(...[...this.#sleepers].map((sleeper) => sleeper.remaining))
    if (this.paused && due < NEVER_MS) {
      this.#advance(due)
    }
  }

  #advance(ms: number): void {
    // A copy: a woken script may sleep again at once, and that sleep starts after this step.
    const waiting = [...this.#sleepers]
    for (const sleeper of waiting) {
      if (sleeper.remaining === NEVER_MS) {
        continue
      }
      sleeper.remaining -= ms
      if (sleeper.remaining <= 0) {
        sleeper.wake()
      }
    }
  }

  #run(): void {
    if (this.#timer || this.paused || this.#sleepers.size === 0) {
      return
    }
    this.#last = performance.now()
    this.#timer = setInterval(() => {
      const now = performance.now()
      const passed = now - this.#last
      this.#last = now
      if (this.paused || this.#sleepers.size === 0) {
        clearInterval(this.#timer ?? undefined)
        this.#timer = null
        return
      }
      const { speed } = this
      const instant = this.catchingUp || speed === 'instant'
      this.#advance(instant ? Number.POSITIVE_INFINITY : passed * speed)
    }, TICK_MS)
  }
}
