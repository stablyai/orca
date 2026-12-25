// Load one session partition after Store pane-identity normalization. Reapply fixed precedence on every load because older builds may rewrite the documents; do not merge disagreements.

import {
  executionHostOfPartition,
  type WorkspaceSessionPartitionId
} from '../../workspace-session/teammate-homes-session-partition'
import type { TerminalLayoutSnapshot } from '../terminal-tab-types'
import type { WorkspaceSessionState } from '../../workspace-session/workspace-session-state-types'
import {
  CARRIED_SESSION_FIELDS,
  FACT_SESSION_FIELDS,
  VIEW_SESSION_FIELDS,
  type CarriedSessionFields,
  type DesktopLayoutView,
  type LayoutContentFacts
} from './workspace-layout-beside'
import { omitStoredFields, pickStoredFields } from './stored-record-fields'
import { loadLeaves, unbindDuplicateTerminals } from './workspace-layout-load-bindings'
import { retireLoadedLegacySurfaces } from './workspace-layout-load-retirement'
import { diffStoredSession } from './workspace-layout-load-report'
import type {
  LoadedWorkspaceLayout,
  WorkspaceLayoutLoadContext,
  WorkspaceLayoutLoadResult
} from './workspace-layout-load-types'
import { saveWorkspaceLayout } from './workspace-layout-save'
import { loadWorkspace } from './workspace-layout-load-workspace'
import { createRecordedLeafReader } from './workspace-layout-recorded-key-order'
import type {
  LegacyLayoutPersistence,
  WorkspaceLayout,
  WorkspaceLayoutModel,
  WorkspaceLayoutRecords
} from '../workspace-layout-model'

/** Partition order: first appearance across the workspace-keyed maps, in this map order. */
export function workspaceKeys(session: WorkspaceSessionState): string[] {
  const seen = new Set<string>()
  const add = (record: Record<string, unknown> | undefined): void => {
    if (!record) {
      return
    }
    for (const key in record) {
      if (Object.hasOwn(record, key)) {
        seen.add(key)
      }
    }
  }
  add(session.tabsByWorktree)
  add(session.unifiedTabs)
  add(session.tabGroups)
  add(session.tabGroupLayouts)
  add(session.openFilesByWorktree)
  add(session.browserTabsByWorktree)
  return [...seen]
}

/** The partition's workspaces: the saved ones, then any holding only empty groups main keeps. */
export function layoutWorkspaceKeys(
  session: WorkspaceSessionState,
  context: Pick<WorkspaceLayoutLoadContext, 'emptyGroupKeys'>
): string[] {
  const keys = workspaceKeys(session)
  const held = context.emptyGroupKeys?.() ?? []
  return held.length === 0 ? keys : [...new Set([...keys, ...held])]
}

/** Keep a terminal row in the workspace whose tab bar/group names it, falling back to its first occurrence. */
function resolveTerminalHomes(session: WorkspaceSessionState): Map<string, string> {
  const homes = new Map<string, string>()
  function* names(key: string): Generator<string> {
    for (const entry of session.unifiedTabs?.[key] ?? []) {
      if (entry.contentType === 'terminal') {
        yield entry.entityId
      }
    }
    for (const group of session.tabGroups?.[key] ?? []) {
      yield* group.tabOrder
    }
  }
  const naming = new Map<string, { seen: Set<string>; remaining: Generator<string> }>()
  const namedByTabBar = (key: string, tabId: string): boolean => {
    let index = naming.get(key)
    if (!index) {
      index = { seen: new Set(), remaining: names(key) }
      naming.set(key, index)
    }
    if (index.seen.has(tabId)) {
      return true
    }
    // Stop at the original first match; later groups need not even be read.
    for (let next = index.remaining.next(); !next.done; next = index.remaining.next()) {
      index.seen.add(next.value)
      if (next.value === tabId) {
        return true
      }
    }
    return false
  }
  for (const [key, rows] of Object.entries(session.tabsByWorktree ?? {})) {
    for (const row of rows) {
      const home = homes.get(row.id)
      if (home === undefined || (!namedByTabBar(home, row.id) && namedByTabBar(key, row.id))) {
        homes.set(row.id, key)
      }
    }
  }
  return homes
}

function loadRecords(session: WorkspaceSessionState): WorkspaceLayoutRecords {
  return {
    ...(session.defaultTerminalTabsAppliedByWorktreeId
      ? { defaultTabsAppliedByWorkspace: session.defaultTerminalTabsAppliedByWorktreeId }
      : {}),
    ...(session.clientHostedBrowserPagesByWorktree
      ? { clientHostedBrowserPagesByWorkspace: session.clientHostedBrowserPagesByWorktree }
      : {}),
    ...(session.closedTerminalPanesByPaneKey
      ? { closedTerminalPanesByPaneKey: session.closedTerminalPanesByPaneKey }
      : {})
  }
}

function loadLegacy(session: WorkspaceSessionState): LegacyLayoutPersistence {
  return {
    terminalRowOwners: Object.fromEntries(
      Object.keys(session.tabsByWorktree ?? {}).map((key) => [key, true as const])
    ),
    ...(session.terminalTopologyRevisionByRepoId
      ? { topologyRevisionByRepoId: session.terminalTopologyRevisionByRepoId }
      : {})
  }
}

/** A closed tab's record goes to the workspace its worktree id names, else it is carried. */
function placeClosedTabs(
  session: WorkspaceSessionState,
  layout: WorkspaceLayoutModel,
  carried: CarriedSessionFields
): void {
  const byWorktree = new Map<string, WorkspaceLayout>()
  for (const workspace of Object.values(layout.workspaces)) {
    byWorktree.set(workspace.worktreeId, byWorktree.get(workspace.worktreeId) ?? workspace)
  }
  for (const [tabId, record] of Object.entries(session.closedTerminalTabTombstonesByTabId ?? {})) {
    const workspace = byWorktree.get(record.worktreeId)
    if (workspace === undefined) {
      carried.unplacedClosedTabs[tabId] = record
    } else {
      const entry = omitStoredFields(record, ['worktreeId'])
      workspace.closedTerminalTabs ??= {}
      Object.defineProperty(workspace.closedTerminalTabs, tabId, {
        value: entry,
        enumerable: true,
        configurable: true,
        writable: true
      })
    }
  }
}

/** A selection naming a dropped row follows its tab-bar twin, as the window's startup does. */
export function followSubsumedTabSelections(
  view: DesktopLayoutView,
  canonicalTabIdBySubsumedTabId: ReadonlyMap<string, string>
): void {
  if (canonicalTabIdBySubsumedTabId.size === 0) {
    return
  }
  const follow = (tabId: string) => canonicalTabIdBySubsumedTabId.get(tabId) ?? tabId
  if (view.activeTabId) {
    view.activeTabId = follow(view.activeTabId)
  }
  if (view.activeTabIdByWorktree) {
    let changed = false
    for (const tabId of Object.values(view.activeTabIdByWorktree)) {
      if (tabId && canonicalTabIdBySubsumedTabId.has(tabId)) {
        changed = true
        break
      }
    }
    if (changed) {
      view.activeTabIdByWorktree = Object.fromEntries(
        Object.entries(view.activeTabIdByWorktree).map(([key, tabId]) => [
          key,
          tabId ? follow(tabId) : tabId
        ])
      )
    }
  }
}

/** Report every stored-to-next-save field difference after resolving fixed precedence. */
export function loadWorkspaceLayout(
  hostId: WorkspaceSessionPartitionId,
  stored: WorkspaceSessionState,
  context: WorkspaceLayoutLoadContext
): WorkspaceLayoutLoadResult {
  const loaded = loadWorkspaceLayoutWithoutReport(hostId, stored, context)
  return { ...loaded, changes: diffStoredSession(stored, saveWorkspaceLayout(loaded)) }
}

/** The same load without the save and diff, for a reader that never writes the result back. */
export function loadWorkspaceLayoutWithoutReport(
  hostId: WorkspaceSessionPartitionId,
  stored: WorkspaceSessionState,
  context: WorkspaceLayoutLoadContext
): LoadedWorkspaceLayout {
  return loadWorkspaceLayoutParts(hostId, stored, context).loaded
}

export type LoadedWorkspaceLayoutParts = {
  loaded: LoadedWorkspaceLayout
  /** Workspace key → its dropped rows' tab-bar twins; only keys that dropped one. */
  subsumedByKey: Map<string, ReadonlyMap<string, string>>
  /** True when `context.editorViewsOf` pruned at least one transient content tab. */
  prunedTransientTabs: boolean
}

/** `subsumedElsewhere` holds the dropped rows of workspaces a partial session leaves out, so selections still follow them. */
export function loadWorkspaceLayoutParts(
  partition: WorkspaceSessionPartitionId,
  stored: WorkspaceSessionState,
  context: WorkspaceLayoutLoadContext,
  subsumedElsewhere?: ReadonlyMap<string, string>
): LoadedWorkspaceLayoutParts {
  const hostId = executionHostOfPartition(partition)
  // The Loader treats `stored` as immutable and allocates fresh records/collections for outputs.
  const session = stored
  const desktopView: DesktopLayoutView = {
    ...pickStoredFields(session, VIEW_SESSION_FIELDS),
    activeRepoId: session.activeRepoId,
    activeWorktreeId: session.activeWorktreeId,
    activeTabId: session.activeTabId,
    groups: {},
    lastFocusedAt: {},
    panes: {},
    editorDrafts: {}
  }
  const facts: LayoutContentFacts = {
    ...pickStoredFields(session, FACT_SESSION_FIELDS),
    tabLabels: {},
    terminalRows: {},
    scrollback: {},
    browserTabs: {}
  }
  let layout: WorkspaceLayoutModel = {
    hostId,
    workspaces: {},
    records: loadRecords(session),
    legacy: loadLegacy(session)
  }
  const terminalHomes = resolveTerminalHomes(session)
  const layouts = new Map<string, TerminalLayoutSnapshot>()
  const recordedLeafId = createRecordedLeafReader(session)
  const canonicalTabIdBySubsumedTabId = new Map(subsumedElsewhere)
  const subsumedByKey = new Map<string, Map<string, string>>()
  let loadingKey = ''
  const subsumed = {
    set(tabId: string, canonicalTabId: string): void {
      canonicalTabIdBySubsumedTabId.set(tabId, canonicalTabId)
      const own = subsumedByKey.get(loadingKey) ?? new Map<string, string>()
      subsumedByKey.set(loadingKey, own.set(tabId, canonicalTabId))
    }
  }
  let prunedTransientTabs = false
  const onTransientTabPruned = (): void => {
    prunedTransientTabs = true
  }
  for (const key of layoutWorkspaceKeys(session, context)) {
    loadingKey = key
    layout.workspaces[key] = loadWorkspace(
      {
        session,
        hostId,
        key,
        terminalHomes,
        context,
        view: desktopView,
        facts,
        layouts,
        canonicalTabIdBySubsumedTabId: subsumed,
        onTransientTabPruned
      },
      recordedLeafId
    )
  }
  followSubsumedTabSelections(desktopView, canonicalTabIdBySubsumedTabId)
  const carried: CarriedSessionFields = {
    ...pickStoredFields(session, CARRIED_SESSION_FIELDS),
    unownedTerminalLayouts: Object.fromEntries(
      Object.entries(session.terminalLayoutsByTabId ?? {}).filter(
        ([tabId]) => !terminalHomes.has(tabId)
      )
    ),
    unplacedSleepingRecords: {},
    unplacedIncarnations: {},
    unplacedClosedTabs: {}
  }
  placeClosedTabs(session, layout, carried)
  loadLeaves(layout, { session, layouts }, { view: desktopView, facts, carried }, context)
  unbindDuplicateTerminals(layout)
  layout = retireLoadedLegacySurfaces(layout, session, carried)
  return { loaded: { layout, desktopView, facts, carried }, subsumedByKey, prunedTransientTabs }
}
