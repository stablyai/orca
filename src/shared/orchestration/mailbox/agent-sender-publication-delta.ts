import type {
  AgentSenderAssociation,
  AgentSenderPublication,
  AgentSenderRevision
} from './agent-sender-associations'

export type AgentSenderAssociationRun =
  | { readonly kind: 'copy'; readonly start: number; readonly count: number }
  | { readonly kind: 'rows'; readonly rows: readonly AgentSenderAssociation[] }

/** Compact IPC diff between two revisions of the same host's whole-host sender publication. */
export type AgentSenderPublicationDelta = {
  readonly baseRevision: AgentSenderRevision
  readonly baseAssociationCount: number
  readonly revision: AgentSenderRevision
  readonly associationRuns: readonly AgentSenderAssociationRun[]
  readonly peerFingerprint?: string
  readonly principals?: AgentSenderPublication['principals']
  readonly attachments?: AgentSenderPublication['attachments']
}

type IndexSlot = number | { indices: number[]; cursor: number }

function addIndex(map: Map<unknown, IndexSlot>, key: unknown, index: number): void {
  const existing = map.get(key)
  if (existing === undefined) {
    map.set(key, index)
  } else if (typeof existing === 'number') {
    map.set(key, { indices: [existing, index], cursor: 0 })
  } else {
    existing.indices.push(index)
  }
}

function takeIndex(
  map: Map<unknown, IndexSlot>,
  key: unknown,
  used: Uint8Array
): number | undefined {
  const slot = map.get(key)
  if (slot === undefined) {
    return undefined
  }
  if (typeof slot === 'number') {
    if (used[slot] === 0) {
      used[slot] = 1
      map.delete(key)
      return slot
    }
    map.delete(key)
    return undefined
  }
  while (slot.cursor < slot.indices.length) {
    const index = slot.indices[slot.cursor++]
    if (used[index] === 0) {
      used[index] = 1
      return index
    }
  }
  map.delete(key)
  return undefined
}

// Compile-time guard so new fields on publication rows cannot silently bypass delta comparison.
type ComparedDeltaField =
  | 'peerFingerprint'
  | 'principals'
  | 'associations'
  | 'attachments'
  | 'identity'
  | 'paneKey'
  | 'worktreeId'
  | 'sessionId'
  | 'dispatchActor'
  | 'homePeerFingerprint'
type UncomparedDeltaField = Exclude<
  | keyof Omit<AgentSenderPublication, 'revision'>
  | keyof AgentSenderPublication['attachments'][number]
  | keyof AgentSenderPublication['principals'][number],
  ComparedDeltaField
>
const everyDeltaFieldCompared: [UncomparedDeltaField] extends [never]
  ? true
  : UncomparedDeltaField = true
void everyDeltaFieldCompared

function associationKey(row: AgentSenderAssociation): string {
  return JSON.stringify([
    row.identity,
    row.paneKey,
    row.worktreeId,
    row.sessionId ?? null,
    row.dispatchActor ?? false
  ])
}

function samePrincipals(
  a: AgentSenderPublication['principals'],
  b: AgentSenderPublication['principals']
): boolean {
  if (a === b) {
    return true
  }
  if (a.length !== b.length) {
    return false
  }
  for (let i = 0; i < a.length; i++) {
    if (
      a[i] !== b[i] &&
      (a[i].peerFingerprint !== b[i].peerFingerprint ||
        a[i].homePeerFingerprint !== b[i].homePeerFingerprint)
    ) {
      return false
    }
  }
  return true
}

function sameAttachments(
  a: AgentSenderPublication['attachments'],
  b: AgentSenderPublication['attachments']
): boolean {
  if (a === b) {
    return true
  }
  if (a.length !== b.length) {
    return false
  }
  for (let i = 0; i < a.length; i++) {
    const left = a[i]
    const right = b[i]
    if (
      left !== right &&
      (left.homePeerFingerprint !== right.homePeerFingerprint ||
        left.identity !== right.identity ||
        left.paneKey !== right.paneKey ||
        left.worktreeId !== right.worktreeId ||
        left.sessionId !== right.sessionId ||
        left.dispatchActor !== right.dispatchActor)
    ) {
      return false
    }
  }
  return true
}

/**
 * Encodes `next` relative to `previous` when doing so avoids shipping most association rows.
 * Returns `null` when a full publication is smaller or cleaner (e.g. epoch mismatch or >50% churn).
 */
export function encodeAgentSenderPublicationDelta(
  previous: AgentSenderPublication,
  next: AgentSenderPublication
): AgentSenderPublicationDelta | null {
  if (
    previous.revision.epoch !== next.revision.epoch ||
    previous.associations.length === 0 ||
    next.associations.length === 0
  ) {
    return null
  }
  const prevRows = previous.associations
  const nextRows = next.associations
  const used = new Uint8Array(prevRows.length)
  const byRef = new Map<unknown, IndexSlot>()
  for (let i = 0; i < prevRows.length; i++) {
    addIndex(byRef, prevRows[i], i)
  }
  let byKey: Map<unknown, IndexSlot> | null = null
  const ensureByKey = () => {
    if (!byKey) {
      byKey = new Map<unknown, IndexSlot>()
      for (let i = 0; i < prevRows.length; i++) {
        if (used[i] === 0) {
          addIndex(byKey, associationKey(prevRows[i]), i)
        }
      }
    }
    return byKey
  }

  const runs: (
    | { kind: 'copy'; start: number; count: number }
    | { kind: 'rows'; rows: AgentSenderAssociation[] }
  )[] = []
  let newRowCount = 0

  for (let i = 0; i < nextRows.length; i++) {
    const row = nextRows[i]
    let matched = takeIndex(byRef, row, used)
    if (matched === undefined) {
      matched = takeIndex(ensureByKey(), associationKey(row), used)
    }
    if (matched !== undefined) {
      const last = runs.at(-1)
      if (last?.kind === 'copy' && last.start + last.count === matched) {
        last.count++
      } else {
        runs.push({ kind: 'copy', start: matched, count: 1 })
      }
    } else {
      newRowCount++
      const last = runs.at(-1)
      if (last?.kind === 'rows') {
        last.rows.push(row)
      } else {
        runs.push({ kind: 'rows', rows: [row] })
      }
    }
  }

  if (newRowCount * 2 >= nextRows.length || runs.length * 2 >= nextRows.length) {
    return null
  }

  return {
    baseRevision: previous.revision,
    baseAssociationCount: prevRows.length,
    revision: next.revision,
    associationRuns: runs,
    ...(next.peerFingerprint ? { peerFingerprint: next.peerFingerprint } : {}),
    ...(!samePrincipals(previous.principals, next.principals)
      ? { principals: next.principals }
      : {}),
    ...(!sameAttachments(previous.attachments, next.attachments)
      ? { attachments: next.attachments }
      : {})
  }
}

/**
 * Applies a delta onto `base`, keeping exact object references for every unchanged association row.
 * Returns `null` if the base does not match the delta's expected revision or bounds.
 */
export function applyAgentSenderPublicationDelta(
  base: AgentSenderPublication,
  baseRevision: AgentSenderRevision,
  delta: AgentSenderPublicationDelta
): AgentSenderPublication | null {
  if (
    baseRevision.epoch !== delta.baseRevision.epoch ||
    baseRevision.revision !== delta.baseRevision.revision ||
    base.associations.length !== delta.baseAssociationCount
  ) {
    return null
  }
  const baseRows = base.associations
  const associations: AgentSenderAssociation[] = []
  for (const run of delta.associationRuns) {
    if (run.kind === 'copy') {
      if (run.start < 0 || run.count <= 0 || run.start + run.count > baseRows.length) {
        return null
      }
      for (let i = 0; i < run.count; i++) {
        associations.push(baseRows[run.start + i])
      }
    } else {
      for (let i = 0; i < run.rows.length; i++) {
        associations.push(run.rows[i])
      }
    }
  }
  return {
    associations,
    principals: delta.principals ?? base.principals,
    attachments: delta.attachments ?? base.attachments,
    ...(delta.peerFingerprint ? { peerFingerprint: delta.peerFingerprint } : {}),
    revision: delta.revision
  }
}

/** Per-window IPC delta encoder that tracks the last whole-host sender publication sent to each window. */
export class WindowAgentSenderDeltaEncoder {
  private readonly lastByWindow = new Map<
    number,
    { rendererGeneration: string; publication: AgentSenderPublication }
  >()

  encodeReply<
    T extends {
      agentSenderAssociations?: AgentSenderPublication
      agentSenderRevision?: AgentSenderRevision
      agentSenderDelta?: AgentSenderPublicationDelta
    }
  >(
    windowId: number,
    rendererGeneration: string,
    agentSenderBase: AgentSenderRevision | undefined,
    result: T,
    onFirstTrack: () => void
  ): Omit<T, 'agentSenderAssociations' | 'agentSenderDelta'> & {
    agentSenderAssociations?: AgentSenderPublication
    agentSenderDelta?: AgentSenderPublicationDelta
  } {
    if (result.agentSenderAssociations) {
      const lastSent = this.lastByWindow.get(windowId)
      const canDiff =
        lastSent !== undefined &&
        lastSent.rendererGeneration === rendererGeneration &&
        agentSenderBase !== undefined &&
        agentSenderBase.epoch === lastSent.publication.revision.epoch &&
        agentSenderBase.revision === lastSent.publication.revision.revision
      const delta = canDiff
        ? encodeAgentSenderPublicationDelta(lastSent.publication, result.agentSenderAssociations)
        : null
      if (!lastSent) {
        onFirstTrack()
      }
      this.lastByWindow.set(windowId, {
        rendererGeneration,
        publication: result.agentSenderAssociations
      })
      if (delta) {
        const { agentSenderAssociations: _omitted, agentSenderDelta: _prevDelta, ...rest } = result
        void _omitted
        void _prevDelta
        return { ...rest, agentSenderDelta: delta }
      }
    } else if (!result.agentSenderRevision) {
      this.lastByWindow.delete(windowId)
    }
    return result
  }

  deleteWindow(windowId: number): void {
    this.lastByWindow.delete(windowId)
  }
}
