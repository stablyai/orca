// One surface's node tree as the host holds it: frames apply atomically, changed nodes get new objects.
import type {
  TspDocNode,
  TspDocumentView,
  TspRegion,
  TspViewCommand
} from './tsp-document-contract'
import { TspDocumentTransaction } from './tsp-document-transaction'
import { applyTspOp } from './tsp-frame-ops'
import { deleteTspNode } from './tsp-tree-ops'
import type { TspWireNode } from './tsp-wire-messages'

export type TspFrameResult = { ok: true } | { ok: false; op: number; error: string }

/** Regions `x keep:true` drops; `main` stays drawn read-only. */
const LIVE_REGIONS: readonly TspRegion[] = ['dock', 'layer']

/** Relative scrolls kept while no view listens; older ones are stale by the time a view mounts. */
const MAX_BUFFERED_SCROLLS = 16

export class TspSurfaceDocument implements TspDocumentView {
  readonly surfaceId: string
  readonly #nodes = new Map<string, TspDocNode>()
  readonly #nodeListeners = new Map<string, Set<() => void>>()
  readonly #focusListeners = new Set<() => void>()
  readonly #commandListeners = new Set<(command: TspViewCommand) => void>()
  /** Commands from frames drawn before any view subscribed: the latest reveal plus the last few scrolls, in order. */
  #bufferedCommands: TspViewCommand[] = []
  #focus: string | null = null
  #suspended = false

  constructor(surfaceId: string, now: number) {
    this.surfaceId = surfaceId
    this.#nodes.set(surfaceId, {
      id: surfaceId,
      kind: 'col',
      props: {},
      children: [],
      parent: null,
      settled: false,
      receivedAt: now,
      ageOrigins: {}
    })
  }

  get nodeCount(): number {
    return this.#nodes.size
  }

  get suspended(): boolean {
    return this.#suspended
  }

  getNode(id: string): TspDocNode | undefined {
    return this.#nodes.get(id)
  }

  subscribeNode(id: string, listener: () => void): () => void {
    let listeners = this.#nodeListeners.get(id)
    if (!listeners) {
      listeners = new Set()
      this.#nodeListeners.set(id, listeners)
    }
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
      if (listeners.size === 0 && this.#nodeListeners.get(id) === listeners) {
        this.#nodeListeners.delete(id)
      }
    }
  }

  getRegionId(region: TspRegion): string | undefined {
    return this.#nodes.get(this.surfaceId)?.children.find((id) => id === region)
  }

  getFocusId(): string | null {
    return this.#focus
  }

  subscribeFocus(listener: () => void): () => void {
    this.#focusListeners.add(listener)
    return () => this.#focusListeners.delete(listener)
  }

  subscribeCommands(listener: (command: TspViewCommand) => void): () => void {
    this.#commandListeners.add(listener)
    const buffered = this.#bufferedCommands
    this.#bufferedCommands = []
    for (const command of buffered) {
      if (this.#nodes.has(command.id)) {
        listener(command)
      }
    }
    return () => this.#commandListeners.delete(listener)
  }

  #bufferCommand(command: TspViewCommand): void {
    const buffer = this.#bufferedCommands
    if (command.type === 'reveal') {
      const previous = buffer.findIndex((entry) => entry.type === 'reveal')
      if (previous !== -1) {
        buffer.splice(previous, 1)
      }
    } else if (buffer.filter((entry) => entry.type === 'scroll').length >= MAX_BUFFERED_SCROLLS) {
      buffer.splice(
        buffer.findIndex((entry) => entry.type === 'scroll'),
        1
      )
    }
    buffer.push(command)
  }

  /** Applies every op or none: the first rejected op rolls the whole frame back. */
  applyFrame(ops: readonly unknown[], now: number): TspFrameResult {
    const tx = this.#begin()
    for (let index = 0; index < ops.length; index++) {
      const error = applyTspOp(tx, ops[index], now)
      if (error !== undefined) {
        tx.rollback()
        return { ok: false, op: index, error }
      }
    }
    this.#commit(tx)
    return { ok: true }
  }

  /** `x keep:true`: the dock, the layer and the focus go; `main` stays. */
  closeLiveRegions(): void {
    const tx = this.#begin()
    for (const region of LIVE_REGIONS) {
      if (this.getRegionId(region) !== undefined) {
        deleteTspNode(tx, region)
      }
    }
    tx.focus = null
    this.#commit(tx)
  }

  /** The subtree below `id` as wire nodes (debug dumps, fixtures). */
  toWireNode(id: string = this.surfaceId): TspWireNode | undefined {
    const node = this.#nodes.get(id)
    if (!node) {
      return undefined
    }
    const children = node.children.flatMap((child) => this.toWireNode(child) ?? [])
    return {
      id,
      k: node.kind,
      ...(Object.keys(node.props).length > 0 ? { p: node.props } : {}),
      ...(children.length > 0 ? { c: children } : {})
    }
  }

  #begin(): TspDocumentTransaction {
    return new TspDocumentTransaction(this.#nodes, this.#focus, this.#suspended)
  }

  /** Listeners run once per frame, after the whole frame is in place. */
  #commit(tx: TspDocumentTransaction): void {
    this.#focus = tx.focus
    this.#suspended = tx.suspended
    const notify: (() => void)[] = []
    for (const id of tx.changedIds()) {
      const listeners = this.#nodeListeners.get(id)
      if (listeners) {
        notify.push(...listeners)
      }
    }
    if (tx.focusChanged) {
      notify.push(...this.#focusListeners)
    }
    for (const listener of notify) {
      listener()
    }
    // A buffered command whose target this frame removed would fall back to scrolling main.
    if (this.#bufferedCommands.length > 0) {
      this.#bufferedCommands = this.#bufferedCommands.filter((command) =>
        this.#nodes.has(command.id)
      )
    }
    for (const command of tx.commands) {
      if (this.#commandListeners.size === 0) {
        this.#bufferCommand(command)
      }
      for (const listener of this.#commandListeners) {
        listener(command)
      }
    }
  }
}
