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

/**
 * Retention per pane (spec §10 budgets 64 MiB; node count stands in for bytes): at most 8 closed
 * surfaces and 200 000 closed nodes, evicted oldest first. The newest closed surface always stays,
 * since the pane may be showing it, and one surface is already capped by the per-surface node limit.
 */
const MAX_CLOSED_SURFACES = 8
const MAX_CLOSED_NODES = 200_000

export class TspSurfaceStack {
  readonly #listeners = new Set<() => void>()
  /** Told each closed surface the retention budget drops, so the program hears `gone`. */
  readonly #onEvict: (id: string) => void
  /** Open order; closed (kept) surfaces stay until replaced or cleared. */
  #entries: TspSurfaceEntry[] = []
  #snapshots: readonly TspSurfaceSnapshot[] = []

  constructor(onEvict: (id: string) => void) {
    this.#onEvict = onEvict
  }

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
    this.#publish(this.#evictClosed())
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
    this.#publish(this.#evictClosed())
    return true
  }

  /** `keep` leaves `main` drawn read-only; screen surfaces are always discarded, and so is a closed one closed without `keep`. */
  close(id: string, keep: boolean): void {
    const entry = this.find(id)
    if (!entry || (keep && entry.snapshot.closed)) {
      return
    }
    if (keep && entry.snapshot.mode !== 'screen') {
      this.#keepClosed(entry)
    } else {
      this.#entries = this.#entries.filter((candidate) => candidate !== entry)
    }
    this.#publish(this.#evictClosed())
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

  /** Drops the oldest closed surfaces over the retention budget; returns the ids to report (`listen:false` ones hear nothing). */
  #evictClosed(): string[] {
    const closed = this.#entries.filter((entry) => entry.snapshot.closed)
    let nodes = closed.reduce((sum, entry) => sum + entry.document.nodeCount, 0)
    let excess = closed.length - MAX_CLOSED_SURFACES
    const evicted = new Set<TspSurfaceEntry>()
    for (const entry of closed.slice(0, -1)) {
      if (excess <= 0 && nodes <= MAX_CLOSED_NODES) {
        break
      }
      evicted.add(entry)
      excess--
      nodes -= entry.document.nodeCount
    }
    if (evicted.size > 0) {
      this.#entries = this.#entries.filter((entry) => !evicted.has(entry))
    }
    return [...evicted].filter((entry) => entry.listen).map((entry) => entry.snapshot.id)
  }

  /** Bottom to top: screen surfaces cover the others. */
  #publish(evicted: readonly string[] = []): void {
    this.#snapshots = [
      ...this.#entries.filter((entry) => entry.snapshot.mode !== 'screen'),
      ...this.#entries.filter((entry) => entry.snapshot.mode === 'screen')
    ].map((entry) => entry.snapshot)
    for (const listener of this.#listeners) {
      listener()
    }
    for (const id of evicted) {
      this.#onEvict(id)
    }
  }
}
