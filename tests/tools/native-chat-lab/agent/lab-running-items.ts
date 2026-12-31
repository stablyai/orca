import type { LabItem, LabItemKind } from '../scenarios/lab-contract.ts'
import { NEVER_MS, type LabClock } from './lab-clock.ts'

export type ItemOutcome = 'done' | 'failed' | 'stopped'

/** Everything in progress. The panel lists it, and can end any of it early. */
export class LabRunningItems {
  /** Off: work runs until the panel or the turn ends it. */
  #autoFinish = true
  #clock: LabClock
  #changed: () => void
  #items = new Map<
    string,
    LabItem & { settle: (outcome: ItemOutcome) => void; retime: () => void }
  >()

  constructor(clock: LabClock, changed: () => void) {
    this.#clock = clock
    this.#changed = changed
  }

  get autoFinish(): boolean {
    return this.#autoFinish
  }

  setAutoFinish(on: boolean): void {
    if (this.#autoFinish !== on) {
      this.#autoFinish = on
      this.#items.forEach((item) => item.retime())
    }
  }

  list(): LabItem[] {
    return [...this.#items.values()].map(({ id, kind, label }) => ({ id, kind, label }))
  }

  settle(id: string, outcome: ItemOutcome): void {
    this.#items.get(id)?.settle(outcome)
  }

  /** Listed until it is answered, which only Orca or the turn's end can do. */
  async waitingOnUser<T>(label: string, asked: Promise<T>): Promise<T> {
    const id = `prompt-${crypto.randomUUID()}`
    this.#items.set(id, { id, kind: 'prompt', label, settle: () => {}, retime: () => {} })
    this.#changed()
    const answer = await asked
    this.#items.delete(id)
    this.#changed()
    return answer
  }

  /** Runs until its time is up, the panel ends it, or the turn does. */
  async run(
    item: { id: string; kind: LabItemKind; label: string },
    ms: number,
    planned: 'done' | 'failed',
    signal?: AbortSignal
  ): Promise<ItemOutcome> {
    const over = new AbortController()
    let outcome: ItemOutcome | null = null
    const settle = (next: ItemOutcome): void => {
      outcome ??= next
      over.abort()
    }
    const stop = (): void => settle('stopped')
    signal?.addEventListener('abort', stop, { once: true })
    if (signal?.aborted) {
      stop()
    }
    let retimed = new AbortController()
    this.#items.set(item.id, { ...item, settle, retime: () => retimed.abort() })
    this.#changed()
    do {
      retimed = new AbortController()
      const scheduled = this.#autoFinish || this.#clock.catchingUp
      await this.#clock.sleep(
        scheduled ? ms : NEVER_MS,
        AbortSignal.any([over.signal, retimed.signal])
      )
    } while (retimed.signal.aborted && !over.signal.aborted)
    signal?.removeEventListener('abort', stop)
    this.#items.delete(item.id)
    this.#changed()
    return outcome ?? planned
  }
}
