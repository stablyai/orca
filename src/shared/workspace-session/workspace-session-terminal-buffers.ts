import type { Repo } from '../repository/repo-types'
import type {
  PendingParkedScrollbackRecord,
  WorkspaceSessionState
} from './workspace-session-state-types'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../workspace/identity/floating-workspace-id'
import { getRepoIdFromWorktreeId } from '../worktree/id'
import { TERMINAL_SCROLLBACK_SESSION_BUFFER_BYTE_LIMIT } from '../terminal/replay/terminal-scrollback-limits'
import { clampUtf8TextTail, isUtf8ByteLengthWithinLimit } from '../text/utf8-byte-limits'
import { parseExecutionHostId } from '../execution-host/execution-host'
import { ownRetainedString } from '../text/own-retained-string'
import { dropEscapeSplitByTailCut } from '../terminal/protocol/escape/terminal-tail-cut-escape'

export type RepoConnection = Pick<Repo, 'id' | 'connectionId' | 'executionHostId'>

type RepoTerminalScrollbackOwner = Pick<RepoConnection, 'connectionId' | 'executionHostId'>

function repoNeedsRendererCapturedScrollback(repo: RepoTerminalScrollbackOwner): boolean {
  if (repo.connectionId) {
    return true
  }
  const parsedHost = parseExecutionHostId(repo.executionHostId)
  return parsedHost !== null && parsedHost.kind !== 'local'
}

function shouldPreserveTerminalScrollbackBuffersForRepoMap(
  worktreeId: string | undefined,
  repoById: ReadonlyMap<string, RepoTerminalScrollbackOwner>
): boolean {
  if (worktreeId === undefined || worktreeId === FLOATING_TERMINAL_WORKTREE_ID) {
    return false
  }
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  const repo = repoById.get(repoId)
  if (repo && repoNeedsRendererCapturedScrollback(repo)) {
    return true
  }
  if (!repoById.has(repoId)) {
    // An unhydrated repo catalog is remote for scrollback retention: dropping its only restore copy loses data. worktree-runtime-owner may safely choose local for its non-destructive decision; do not copy that default here.
    return true
  }
  return false
}

export function shouldPreserveTerminalScrollbackBuffers(
  worktreeId: string | undefined,
  repos: readonly RepoConnection[]
): boolean {
  return shouldPreserveTerminalScrollbackBuffersForRepoMap(
    worktreeId,
    new Map(repos.map((repo) => [repo.id, repo] as const))
  )
}

export function capTerminalScrollbackSessionBuffer(buffer: string): string {
  if (isUtf8ByteLengthWithinLimit(buffer, TERMINAL_SCROLLBACK_SESSION_BUFFER_BYTE_LIMIT)) {
    return buffer
  }
  const tail = clampUtf8TextTail(buffer, TERMINAL_SCROLLBACK_SESSION_BUFFER_BYTE_LIMIT).text
  const beforeCut = buffer.slice(0, buffer.length - tail.length)
  return ownRetainedString(dropEscapeSplitByTailCut(beforeCut, tail))
}

type TerminalLayout = WorkspaceSessionState['terminalLayoutsByTabId'][string]

type CappedLeafBuffers = { buffers: Record<string, string> | undefined; changed: boolean }

// Pure in their input object: a repeat save hands back the same output, so unchanged entries compare by identity.
const cappedByBuffers = new WeakMap<Record<string, string>, CappedLeafBuffers>()
const cappedLayouts = new WeakMap<TerminalLayout, TerminalLayout>()
const layoutsWithoutBuffers = new WeakMap<TerminalLayout, TerminalLayout>()

function memoized<K extends object, V>(cache: WeakMap<K, V>, key: K, build: (key: K) => V): V {
  let value = cache.get(key)
  if (value === undefined) {
    value = build(key)
    cache.set(key, value)
  }
  return value
}

function capTerminalScrollbackLeafBuffers(
  buffers: Record<string, string> | undefined
): CappedLeafBuffers {
  return buffers
    ? memoized(cappedByBuffers, buffers, capLeafBuffers)
    : { buffers: undefined, changed: false }
}

function capLeafBuffers(buffers: Record<string, string>): CappedLeafBuffers {
  let changed = false
  const capped: Record<string, string> = {}
  for (const [leafId, buffer] of Object.entries(buffers)) {
    const next = capTerminalScrollbackSessionBuffer(buffer)
    capped[leafId] = next
    changed ||= next !== buffer
  }
  return { buffers: Object.keys(capped).length > 0 ? capped : undefined, changed }
}

/** Both homes a tab's scrollback can persist in; every one must pass through the cap below. */
export const TERMINAL_SCROLLBACK_SESSION_HOMES = [
  'terminalLayoutsByTabId',
  'localOnlyScrollbackByTabId'
] as const satisfies readonly (keyof WorkspaceSessionState)[]

function layoutWithoutBuffers(layout: TerminalLayout): TerminalLayout {
  return memoized(layoutsWithoutBuffers, layout, () => {
    const stripped = { ...layout }
    delete stripped.buffersByLeafId
    delete stripped.scrollbackRefsByLeafId
    return stripped
  })
}

function leafPreserved(
  tabId: string | undefined,
  leafId: string,
  layout: TerminalLayout | undefined,
  pendingByPaneKey: Readonly<Record<string, PendingParkedScrollbackRecord>> | undefined
): boolean {
  if (
    tabId !== undefined &&
    pendingByPaneKey !== undefined &&
    Object.hasOwn(pendingByPaneKey, `${tabId}:${leafId}`)
  ) {
    return true
  }
  const bound = layout?.ptyIdsByLeafId
  return Boolean(bound && Object.keys(bound).length > 0 && bound[leafId] === undefined)
}

function pruneLeafRecordByPredicate<T>(
  record: Record<string, T> | undefined,
  keep: (leafId: string) => boolean
): { record: Record<string, T> | undefined; changed: boolean } {
  if (!record) {
    return { record: undefined, changed: false }
  }
  let changed = false
  const kept: Record<string, T> = {}
  for (const [leafId, value] of Object.entries(record)) {
    if (keep(leafId)) {
      kept[leafId] = value
    } else {
      changed = true
    }
  }
  if (!changed) {
    return { record, changed: false }
  }
  return { record: Object.keys(kept).length > 0 ? kept : undefined, changed: true }
}

export function pruneTerminalLayoutScrollbackForTab(
  layout: TerminalLayout,
  tab: { worktreeId: string; ptyId: string | null } | undefined,
  repoById: ReadonlyMap<string, RepoTerminalScrollbackOwner>,
  tabId?: string,
  pendingByPaneKey?: Readonly<Record<string, PendingParkedScrollbackRecord>>
): TerminalLayout {
  if (!layout.buffersByLeafId && !layout.scrollbackRefsByLeafId) {
    return layout
  }
  // A dormant tab has no live PTY to replay from, so its saved buffer is the only copy.
  const preservesWholeTab =
    tab?.ptyId === null ||
    shouldPreserveTerminalScrollbackBuffersForRepoMap(tab?.worktreeId, repoById)
  if (preservesWholeTab) {
    const capped = capTerminalScrollbackLeafBuffers(layout.buffersByLeafId)
    if (!capped.changed) {
      return layout
    }
    return memoized(cappedLayouts, layout, () => ({
      ...layout,
      buffersByLeafId: capped.buffers
    }))
  }
  const hasSelectivePreservation =
    (pendingByPaneKey !== undefined && Object.keys(pendingByPaneKey).length > 0) ||
    (layout.ptyIdsByLeafId !== undefined && Object.keys(layout.ptyIdsByLeafId).length > 0)
  if (!hasSelectivePreservation) {
    return layoutWithoutBuffers(layout)
  }
  const keepLeaf = (leafId: string): boolean =>
    leafPreserved(tabId, leafId, layout, pendingByPaneKey)
  const keptBuffers = pruneLeafRecordByPredicate(layout.buffersByLeafId, keepLeaf)
  const keptRefs = pruneLeafRecordByPredicate(layout.scrollbackRefsByLeafId, keepLeaf)
  if (!keptBuffers.record && !keptRefs.record) {
    return layoutWithoutBuffers(layout)
  }
  const capped = capTerminalScrollbackLeafBuffers(keptBuffers.record)
  if (!keptBuffers.changed && !keptRefs.changed && !capped.changed) {
    return layout
  }
  const next: TerminalLayout = { ...layout }
  if (capped.buffers) {
    next.buffersByLeafId = capped.buffers
  } else {
    delete next.buffersByLeafId
  }
  if (keptRefs.record) {
    next.scrollbackRefsByLeafId = keptRefs.record
  } else {
    delete next.scrollbackRefsByLeafId
  }
  return next
}

export function pruneLocalTerminalScrollbackBuffers(
  session: WorkspaceSessionState,
  repos: readonly RepoConnection[]
): WorkspaceSessionState {
  const pendingByPaneKey = session.pendingParkedScrollbackByPaneKey
  let repoById: Map<string, RepoConnection> | null = null
  let tabById: Map<string, { worktreeId: string; ptyId: string | null }> | null = null
  const tabsByWorktree = session.tabsByWorktree ?? {}
  const ensureIndexes = (): void => {
    repoById ??= new Map(repos.map((repo) => [repo.id, repo] as const))
    if (!tabById) {
      tabById = new Map()
      for (const [worktreeId, tabs] of Object.entries(tabsByWorktree)) {
        for (const tab of tabs) {
          tabById.set(tab.id, { worktreeId, ptyId: tab.ptyId })
        }
      }
    }
  }
  const preservesScrollback = (tabId: string): boolean => {
    ensureIndexes()
    const tab = tabById!.get(tabId)
    // A dormant tab has no live PTY to replay from, so its saved buffer is the only copy.
    return (
      tab?.ptyId === null ||
      shouldPreserveTerminalScrollbackBuffersForRepoMap(tab?.worktreeId, repoById!)
    )
  }

  const terminalLayoutsByTabIdForRead = session.terminalLayoutsByTabId ?? {}
  let terminalLayoutsByTabId: WorkspaceSessionState['terminalLayoutsByTabId'] | null = null
  for (const [tabId, layout] of Object.entries(terminalLayoutsByTabIdForRead)) {
    if (!layout.buffersByLeafId && !layout.scrollbackRefsByLeafId) {
      continue
    }
    ensureIndexes()
    const next = pruneTerminalLayoutScrollbackForTab(
      layout,
      tabById!.get(tabId),
      repoById!,
      tabId,
      pendingByPaneKey
    )
    if (next !== layout) {
      terminalLayoutsByTabId ??= { ...terminalLayoutsByTabIdForRead }
      terminalLayoutsByTabId[tabId] = next
    }
  }

  // Cap the local-only home too: it stays inline rather than being externalized to refs.
  const localOnlyForRead = session.localOnlyScrollbackByTabId
  let localOnlyScrollbackByTabId: Record<string, Record<string, string>> | null = null
  for (const [tabId, buffers] of Object.entries(localOnlyForRead ?? {})) {
    let nextBuffers: Record<string, string> | undefined
    let changed: boolean
    if (preservesScrollback(tabId)) {
      const capped = capTerminalScrollbackLeafBuffers(buffers)
      nextBuffers = capped.buffers
      changed = capped.changed
    } else {
      const layout = terminalLayoutsByTabIdForRead[tabId]
      const kept = pruneLeafRecordByPredicate(buffers, (leafId) =>
        leafPreserved(tabId, leafId, layout, pendingByPaneKey)
      )
      const capped = capTerminalScrollbackLeafBuffers(kept.record)
      nextBuffers = capped.buffers
      changed = kept.changed || capped.changed
    }
    if (!changed) {
      continue
    }
    localOnlyScrollbackByTabId ??= { ...localOnlyForRead }
    if (nextBuffers) {
      localOnlyScrollbackByTabId[tabId] = nextBuffers
    } else {
      delete localOnlyScrollbackByTabId[tabId]
    }
  }

  if (!terminalLayoutsByTabId && !localOnlyScrollbackByTabId) {
    return session
  }

  return {
    ...session,
    // Local daemon history/checkpoints own restart scrollback. Retain remote/runtime captures because teardown may leave no local history.
    ...(terminalLayoutsByTabId ? { terminalLayoutsByTabId } : {}),
    ...(localOnlyScrollbackByTabId ? { localOnlyScrollbackByTabId } : {})
  }
}
