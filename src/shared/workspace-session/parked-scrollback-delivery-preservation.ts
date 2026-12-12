import { makePaneKey, parsePaneKey } from '../workspace-layout/stable-pane-id'
import { layoutContainsLeafId } from '../workspace-layout/terminal-topology/terminal-pane-tree'
import type {
  PendingParkedScrollbackRecord,
  WorkspaceSessionState
} from './workspace-session-state-types'
import type { WorkspaceSessionPartitionId } from './teammate-homes-session-partition'

export type ParkedScrollbackPaneTarget = {
  worktreeId: string
  tabId: string
  leafId: string
  hostId?: WorkspaceSessionPartitionId | null
}

function omitKey<T>(
  record: Record<string, T> | undefined,
  key: string
): Record<string, T> | undefined {
  if (!record || !Object.hasOwn(record, key)) {
    return record
  }
  const { [key]: _removed, ...rest } = record
  return Object.keys(rest).length > 0 ? rest : undefined
}

/** Preserve durable parked-scrollback holds and their leaf records across saves until delivered or closed. */
export function preservePendingParkedScrollback(
  session: WorkspaceSessionState,
  prior: WorkspaceSessionState | null | undefined
): WorkspaceSessionState {
  const priorPending = prior?.pendingParkedScrollbackByPaneKey
  const incomingPending = session.pendingParkedScrollbackByPaneKey
  if (!priorPending && !incomingPending) {
    return session
  }
  const mergedPending: Record<string, PendingParkedScrollbackRecord> = {}
  const candidateKeys = new Set([
    ...Object.keys(priorPending ?? {}),
    ...Object.keys(incomingPending ?? {})
  ])
  let nextLayouts = session.terminalLayoutsByTabId
  let nextLocalOnly = session.localOnlyScrollbackByTabId

  for (const paneKey of candidateKeys) {
    const parsed = parsePaneKey(paneKey)
    if (!parsed) {
      continue
    }
    const { tabId, leafId } = parsed
    const layout = nextLayouts?.[tabId]
    if (!layout || (layout.root && !layoutContainsLeafId(layout.root, leafId))) {
      // Explicit tab or split-leaf close drops the hold so retired snapshot files clean up.
      continue
    }
    const record = incomingPending?.[paneKey] ?? priorPending?.[paneKey]
    if (!record) {
      continue
    }
    mergedPending[paneKey] = record
    const priorLocal = prior?.localOnlyScrollbackByTabId?.[tabId]?.[leafId]
    if (priorLocal !== undefined && nextLocalOnly?.[tabId]?.[leafId] === undefined) {
      const copy =
        nextLocalOnly === session.localOnlyScrollbackByTabId
          ? { ...session.localOnlyScrollbackByTabId }
          : (nextLocalOnly ?? {})
      copy[tabId] = { ...copy[tabId], [leafId]: priorLocal }
      nextLocalOnly = copy
    }
    const priorLayout = prior?.terminalLayoutsByTabId?.[tabId]
    const priorBuf = priorLayout?.buffersByLeafId?.[leafId]
    const priorRef = priorLayout?.scrollbackRefsByLeafId?.[leafId]
    const needsBuf = priorBuf !== undefined && layout.buffersByLeafId?.[leafId] === undefined
    const needsRef = priorRef !== undefined && layout.scrollbackRefsByLeafId?.[leafId] === undefined
    if (needsBuf || needsRef) {
      if (nextLayouts === session.terminalLayoutsByTabId) {
        nextLayouts = { ...session.terminalLayoutsByTabId }
      }
      nextLayouts[tabId] = {
        ...layout,
        ...(needsBuf ? { buffersByLeafId: { ...layout.buffersByLeafId, [leafId]: priorBuf } } : {}),
        ...(needsRef
          ? { scrollbackRefsByLeafId: { ...layout.scrollbackRefsByLeafId, [leafId]: priorRef } }
          : {})
      }
    }
  }

  const nextPending = Object.keys(mergedPending).length > 0 ? mergedPending : undefined
  const pendingChanged =
    (nextPending === undefined) !== (incomingPending === undefined) ||
    (nextPending !== undefined &&
      incomingPending !== undefined &&
      (Object.keys(nextPending).length !== Object.keys(incomingPending).length ||
        Object.keys(nextPending).some((k) => nextPending[k] !== incomingPending[k])))
  if (
    !pendingChanged &&
    nextLayouts === session.terminalLayoutsByTabId &&
    nextLocalOnly === session.localOnlyScrollbackByTabId
  ) {
    return session
  }
  const result: WorkspaceSessionState = {
    ...session,
    terminalLayoutsByTabId: nextLayouts,
    ...(nextLocalOnly !== undefined ? { localOnlyScrollbackByTabId: nextLocalOnly } : {})
  }
  if (nextPending) {
    result.pendingParkedScrollbackByPaneKey = nextPending
  } else {
    delete result.pendingParkedScrollbackByPaneKey
  }
  return result
}

/** Record or update the durable pending-delivery hold for a leaf. */
export function withPendingParkedScrollbackForLeaf(
  session: WorkspaceSessionState,
  tabId: string,
  leafId: string,
  record: PendingParkedScrollbackRecord
): WorkspaceSessionState {
  const paneKey = makePaneKey(tabId, leafId)
  const existing = session.pendingParkedScrollbackByPaneKey?.[paneKey]
  if (
    existing &&
    existing.ptyId === record.ptyId &&
    existing.incarnationId === record.incarnationId &&
    existing.providerSeeded === record.providerSeeded &&
    existing.readFailed === record.readFailed
  ) {
    return session
  }
  return {
    ...session,
    pendingParkedScrollbackByPaneKey: {
      ...session.pendingParkedScrollbackByPaneKey,
      [paneKey]: record
    }
  }
}

/** Keep the durable hold intact when an unconfirmed binding retires, clearing only its dead PTY ID. */
export function clearPendingParkedScrollbackBindingForLeaf(
  session: WorkspaceSessionState,
  tabId: string,
  leafId: string,
  ptyId: string
): WorkspaceSessionState {
  const paneKey = makePaneKey(tabId, leafId)
  const existing = session.pendingParkedScrollbackByPaneKey?.[paneKey]
  if (!existing || existing.ptyId !== ptyId) {
    return session
  }
  const nextRecord: PendingParkedScrollbackRecord = existing.readFailed ? { readFailed: true } : {}
  return {
    ...session,
    pendingParkedScrollbackByPaneKey: {
      ...session.pendingParkedScrollbackByPaneKey,
      [paneKey]: nextRecord
    }
  }
}

/** Retire one delivered leaf's parked scrollback and durable hold without touching dormant siblings. */
export function stripDeliveredParkedScrollbackForLeaf(
  session: WorkspaceSessionState,
  tabId: string,
  leafId: string,
  expected?: { ptyId?: string; incarnationId?: string }
): WorkspaceSessionState {
  const paneKey = makePaneKey(tabId, leafId)
  const pending = session.pendingParkedScrollbackByPaneKey?.[paneKey]
  if (pending?.readFailed) {
    return session
  }
  if (expected?.ptyId && pending?.ptyId && pending.ptyId !== expected.ptyId) {
    return session
  }
  if (
    expected?.incarnationId &&
    pending?.incarnationId &&
    pending.incarnationId !== expected.incarnationId
  ) {
    return session
  }

  let nextLocalOnly = session.localOnlyScrollbackByTabId
  const tabLocalOnly = session.localOnlyScrollbackByTabId?.[tabId]
  if (tabLocalOnly && Object.hasOwn(tabLocalOnly, leafId)) {
    const keptLeaves = omitKey(tabLocalOnly, leafId)
    const updated = { ...session.localOnlyScrollbackByTabId }
    if (keptLeaves) {
      updated[tabId] = keptLeaves
    } else {
      delete updated[tabId]
    }
    nextLocalOnly = updated
  }

  let nextLayouts = session.terminalLayoutsByTabId
  const layout = session.terminalLayoutsByTabId?.[tabId]
  if (layout) {
    const keptBuffers = omitKey(layout.buffersByLeafId, leafId)
    const keptRefs = omitKey(layout.scrollbackRefsByLeafId, leafId)
    if (keptBuffers !== layout.buffersByLeafId || keptRefs !== layout.scrollbackRefsByLeafId) {
      const nextLayout = { ...layout }
      if (keptBuffers) {
        nextLayout.buffersByLeafId = keptBuffers
      } else {
        delete nextLayout.buffersByLeafId
      }
      if (keptRefs) {
        nextLayout.scrollbackRefsByLeafId = keptRefs
      } else {
        delete nextLayout.scrollbackRefsByLeafId
      }
      nextLayouts = { ...session.terminalLayoutsByTabId, [tabId]: nextLayout }
    }
  }

  const nextPending = omitKey(session.pendingParkedScrollbackByPaneKey, paneKey)
  if (
    nextPending === session.pendingParkedScrollbackByPaneKey &&
    nextLocalOnly === session.localOnlyScrollbackByTabId &&
    nextLayouts === session.terminalLayoutsByTabId
  ) {
    return session
  }
  const result: WorkspaceSessionState = {
    ...session,
    terminalLayoutsByTabId: nextLayouts,
    ...(nextLocalOnly !== undefined ? { localOnlyScrollbackByTabId: nextLocalOnly } : {})
  }
  if (nextPending) {
    result.pendingParkedScrollbackByPaneKey = nextPending
  } else {
    delete result.pendingParkedScrollbackByPaneKey
  }
  return result
}
