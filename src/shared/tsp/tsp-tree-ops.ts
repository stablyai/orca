// Structural frame ops (add, move, del) and the document limits they enforce.
import { stampTspAgeOrigins } from './tsp-age-origins'
import type { TspDocumentTransaction, TspDraftNode } from './tsp-document-transaction'
import { isTspRecord } from './tsp-prop-readers'
import { isTspId } from './tsp-wire-decoding'

export const TSP_MAX_NODES = 200_000
export const TSP_MAX_DEPTH = 64

/** Depth of `id` below the root (root = 0). */
function depthOf(tx: TspDocumentTransaction, id: string): number {
  let depth = 0
  for (let node = tx.get(id); node?.parent; node = tx.get(node.parent)) {
    depth++
  }
  return depth
}

function heightOf(tx: TspDocumentTransaction, id: string): number {
  const node = tx.get(id)
  let height = 0
  for (const child of node?.children ?? []) {
    height = Math.max(height, 1 + heightOf(tx, child))
  }
  return height
}

function mount(
  tx: TspDocumentTransaction,
  wire: unknown,
  parent: string,
  depth: number,
  now: number
): string | undefined {
  if (!isTspRecord(wire) || !isTspId(wire.id) || !isTspId(wire.k)) {
    return 'malformed node'
  }
  const { id, k, p, c } = wire
  if ((p !== undefined && !isTspRecord(p)) || (c !== undefined && !Array.isArray(c))) {
    return `malformed node ${id}`
  }
  if (depth > TSP_MAX_DEPTH) {
    return `node ${id} deeper than ${TSP_MAX_DEPTH}`
  }
  if (tx.get(id)) {
    return `duplicate id ${id}`
  }
  if (tx.size >= TSP_MAX_NODES) {
    return `over ${TSP_MAX_NODES} nodes`
  }
  const props: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(p ?? {})) {
    if (value !== null) {
      props[key] = value
    }
  }
  const node: TspDraftNode = {
    id,
    kind: k,
    props,
    children: [],
    parent,
    settled: false,
    receivedAt: now,
    ageOrigins: stampTspAgeOrigins({}, props, now)
  }
  tx.insert(node)
  for (const child of c ?? []) {
    const error = mount(tx, child, id, depth + 1, now)
    if (error) {
      return error
    }
    if (isTspRecord(child) && isTspId(child.id)) {
      node.children.push(child.id)
    }
  }
  return undefined
}

function insertChild(parent: TspDraftNode, id: string, before: string | null): string | undefined {
  if (before === null) {
    parent.children.push(id)
    return undefined
  }
  const at = parent.children.indexOf(before)
  if (at === -1) {
    return `before ${before} is not a child of ${parent.id}`
  }
  parent.children.splice(at, 0, id)
  return undefined
}

function removeSubtree(tx: TspDocumentTransaction, id: string): void {
  for (const child of tx.get(id)?.children ?? []) {
    removeSubtree(tx, child)
  }
  if (tx.focus === id) {
    tx.focus = null
  }
  tx.remove(id)
}

/** Detaches `id` from its parent and removes it with its subtree. */
export function deleteTspNode(tx: TspDocumentTransaction, id: string): void {
  const parentId = tx.get(id)?.parent
  const parent = parentId ? tx.draft(parentId) : undefined
  if (parent) {
    parent.children.splice(parent.children.indexOf(id), 1)
  }
  removeSubtree(tx, id)
}

export function applyTspAdd(
  tx: TspDocumentTransaction,
  op: readonly unknown[],
  now: number
): string | undefined {
  const [, id, parentId, before, wire] = op
  if (!isTspId(id) || !isTspId(parentId) || (before !== null && !isTspId(before))) {
    return 'malformed add op'
  }
  if (!isTspRecord(wire) || wire.id !== id) {
    return `node id does not match ${id}`
  }
  const parent = tx.draft(parentId)
  if (!parent) {
    return `unknown id ${parentId}`
  }
  if (before !== null && !parent.children.includes(before)) {
    return `before ${before} is not a child of ${parentId}`
  }
  return (
    mount(tx, wire, parentId, depthOf(tx, parentId) + 1, now) ?? insertChild(parent, id, before)
  )
}

export function applyTspMove(
  tx: TspDocumentTransaction,
  op: readonly unknown[]
): string | undefined {
  const [, id, parentId, before] = op
  if (!isTspId(id) || !isTspId(parentId) || (before !== null && !isTspId(before))) {
    return 'malformed move op'
  }
  const node = tx.get(id)
  if (!node) {
    return `unknown id ${id}`
  }
  if (!tx.get(parentId)) {
    return `unknown id ${parentId}`
  }
  if (node.parent === null) {
    return 'cannot move the root'
  }
  for (let at = tx.get(parentId); at; at = at.parent ? tx.get(at.parent) : undefined) {
    if (at.id === id) {
      return `cannot move ${id} into its own subtree`
    }
  }
  if (before === id) {
    return `cannot move ${id} before itself`
  }
  if (depthOf(tx, parentId) + 1 + heightOf(tx, id) > TSP_MAX_DEPTH) {
    return `node ${id} deeper than ${TSP_MAX_DEPTH}`
  }
  const oldParent = tx.draft(node.parent)
  oldParent?.children.splice(oldParent.children.indexOf(id), 1)
  const draft = tx.draft(id)
  const parent = tx.draft(parentId)
  if (!draft || !parent) {
    return `unknown id ${id}`
  }
  draft.parent = parentId
  return insertChild(parent, id, before)
}

export function applyTspDel(tx: TspDocumentTransaction, id: unknown): string | undefined {
  if (!isTspId(id)) {
    return 'malformed del op'
  }
  const node = tx.get(id)
  if (!node) {
    return `unknown id ${id}`
  }
  if (node.parent === null) {
    return 'cannot delete the root'
  }
  deleteTspNode(tx, id)
  return undefined
}
