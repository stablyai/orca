// A pane's surfaces and the per-mode replacement rules of `o` and `x`.
import type { TspSurfaceSnapshot } from './tsp-document-contract'
import { TspSurfaceDocument } from './tsp-surface-document'
import type { TspOpen } from './tsp-wire-messages'

export type TspSurfaceEntry = {
  snapshot: TspSurfaceSnapshot
  readonly document: TspSurfaceDocument
  /** An adopting `o` sets it again. */
  listen: boolean
}

export class TspSurfaceStack {
  readonly #listeners = new Set<() => void>()
  /** Open order; closed (kept) surfaces stay until replaced or cleared. */
  #entries: TspSurfaceEntry[] = []
  #snapshots: readonly TspSurfaceSnapshot[] = []

  get snapshots(): readonly TspSurfaceSnapshot[] {
    return this.#snapshots
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener)
    return () => this.#listeners.delete(listener)
  }

  find(id: string): TspSurfaceEntry | undefined {
    return this.#entries.find((entry) => entry.snapshot.id === id)
  }

  hasLive(): boolean {
    return this.#entries.some((entry) => !entry.snapshot.closed)
  }

  hasListening(): boolean {
    return this.#entries.some((entry) => !entry.snapshot.closed && entry.listen)
  }

  topLiveId(): string | undefined {
    return this.#snapshots.findLast((snapshot) => !snapshot.closed)?.id
  }

  /** One live surface per mode: a new one keeps inline/flow closed and discards screen; inline also discards screen. */
  open(open: TspOpen, now: number): void {
    const kept: TspSurfaceEntry[] = []
    for (const entry of this.#entries) {
      const { id, mode, closed } = entry.snapshot
      const discard = !closed && mode === 'screen' && open.mode !== 'flow'
      if (id === open.id || discard) {
        continue
      }
      if (!closed && mode === open.mode) {
        this.#keepClosed(entry)
      }
      kept.push(entry)
    }
    const snapshot: TspSurfaceSnapshot = {
      id: open.id,
      mode: open.mode,
      ...(open.title === undefined ? {} : { title: open.title }),
      ...(open.role === undefined ? {} : { role: open.role }),
      closed: false,
      suspended: false
    }
    const document = new TspSurfaceDocument(open.id, now)
    this.#entries = [...kept, { snapshot, document, listen: open.listen }]
    this.#publish()
  }

  /**
   * Reopens the inline surface `open.id` with its document, replacing like a new inline `o`;
   * false when the pane has no such surface. Adopting the live one does nothing.
   */
  adopt(open: TspOpen): boolean {
    const target = this.find(open.id)
    if (!target || target.snapshot.mode !== 'inline') {
      return false
    }
    if (!target.snapshot.closed) {
      return true
    }
    const kept = this.#entries.filter((entry) => {
      const { mode, closed } = entry.snapshot
      if (entry === target) {
        return false
      }
      if (closed) {
        return true
      }
      if (mode === 'inline') {
        this.#keepClosed(entry)
      }
      return mode !== 'screen'
    })
    // Like a new `o`, the adopted surface becomes the newest one.
    this.#entries = [...kept, target]
    target.snapshot = {
      ...target.snapshot,
      ...(open.title === undefined ? {} : { title: open.title }),
      ...(open.role === undefined ? {} : { role: open.role }),
      closed: false
    }
    target.listen = open.listen
    this.#publish()
    return true
  }

  /** `keep` leaves `main` drawn read-only; screen surfaces are always discarded. */
  close(id: string, keep: boolean): void {
    const entry = this.find(id)
    if (!entry || entry.snapshot.closed) {
      return
    }
    if (keep && entry.snapshot.mode !== 'screen') {
      this.#keepClosed(entry)
    } else {
      this.#entries = this.#entries.filter((candidate) => candidate !== entry)
    }
    this.#publish()
  }

  syncSuspended(entry: TspSurfaceEntry): void {
    if (entry.document.suspended !== entry.snapshot.suspended) {
      entry.snapshot = { ...entry.snapshot, suspended: entry.document.suspended }
      this.#publish()
    }
  }

  clear(): void {
    if (this.#entries.length > 0) {
      this.#entries = []
      this.#publish()
    }
  }

  dispose(): void {
    this.clear()
    this.#listeners.clear()
  }

  #keepClosed(entry: TspSurfaceEntry): void {
    entry.document.closeLiveRegions()
    entry.snapshot = { ...entry.snapshot, closed: true }
  }

  /** Bottom to top: screen surfaces cover the others. */
  #publish(): void {
    this.#snapshots = [
      ...this.#entries.filter((entry) => entry.snapshot.mode !== 'screen'),
      ...this.#entries.filter((entry) => entry.snapshot.mode === 'screen')
    ].map((entry) => entry.snapshot)
    for (const listener of this.#listeners) {
      listener()
    }
  }
}
