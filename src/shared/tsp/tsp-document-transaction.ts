// Copy-on-write staging for one frame: published node objects are never mutated, so a frame can roll back.
import type { TspDocNode, TspViewCommand } from './tsp-document-contract'

/** A node object created during the current frame; nobody outside the frame has seen it yet. */
export type TspDraftNode = {
  id: string
  kind: string
  props: Record<string, unknown>
  children: string[]
  parent: string | null
  settled: boolean
  receivedAt: number
  ageOrigins: Readonly<Record<string, number>>
}

export class TspDocumentTransaction {
  readonly #nodes: Map<string, TspDocNode>
  /** Node object each touched id had before the frame (undefined: it did not exist). */
  readonly #originals = new Map<string, TspDocNode | undefined>()
  readonly #drafts = new Map<string, TspDraftNode>()
  readonly #initialFocus: string | null
  readonly #initialSuspended: boolean
  focus: string | null
  suspended: boolean
  readonly commands: TspViewCommand[] = []

  constructor(nodes: Map<string, TspDocNode>, focus: string | null, suspended: boolean) {
    this.#nodes = nodes
    this.focus = focus
    this.#initialFocus = focus
    this.suspended = suspended
    this.#initialSuspended = suspended
  }

  get size(): number {
    return this.#nodes.size
  }

  get(id: string): TspDocNode | undefined {
    return this.#nodes.get(id)
  }

  /** A writable copy of `id`, made once per frame; it replaces the published object. */
  draft(id: string): TspDraftNode | undefined {
    const existing = this.#drafts.get(id)
    if (existing) {
      return existing
    }
    const node = this.#nodes.get(id)
    if (!node) {
      return undefined
    }
    const copy: TspDraftNode = {
      ...node,
      props: { ...node.props },
      children: [...node.children]
    }
    this.#remember(id, node)
    this.#nodes.set(id, copy)
    this.#drafts.set(id, copy)
    return copy
  }

  insert(node: TspDraftNode): void {
    this.#remember(node.id, this.#nodes.get(node.id))
    this.#nodes.set(node.id, node)
    this.#drafts.set(node.id, node)
  }

  /** Removes `id` alone; the caller detaches it and removes its subtree. */
  remove(id: string): void {
    this.#remember(id, this.#nodes.get(id))
    this.#nodes.delete(id)
    this.#drafts.delete(id)
  }

  rollback(): void {
    for (const [id, original] of this.#originals) {
      if (original) {
        this.#nodes.set(id, original)
      } else {
        this.#nodes.delete(id)
      }
    }
    this.focus = this.#initialFocus
    this.suspended = this.#initialSuspended
    this.commands.length = 0
  }

  /** Ids whose published object differs from the one before the frame. */
  changedIds(): string[] {
    const changed: string[] = []
    for (const [id, original] of this.#originals) {
      if (this.#nodes.get(id) !== original) {
        changed.push(id)
      }
    }
    return changed
  }

  get focusChanged(): boolean {
    return this.focus !== this.#initialFocus
  }

  #remember(id: string, node: TspDocNode | undefined): void {
    if (!this.#originals.has(id)) {
      this.#originals.set(id, node)
    }
  }
}
