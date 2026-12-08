// What a window's saves carry for workspaces main owns: the window's own view (selection, focus, drafts) and the facts
// it reports, per changed workspace. Main writes them into its own layout records; it never loads the window's layout.

import type { ExecutionHostId } from '../../execution-host/execution-host'
import type { WorkspaceSessionState } from '../../workspace-session/workspace-session-state-types'
import {
  VIEW_SESSION_FIELDS,
  type DesktopLayoutView,
  type LayoutContentFacts
} from './workspace-layout-beside'
import { pickStoredFields, setSafeProp } from './stored-record-fields'
import { structuralValuesEqual } from '../../collections/structural-value-equality'
import { loadWorkspaceLayoutWithoutReport } from './workspace-layout-load'
import { loadTiedSlice, tieWorkspaces } from './workspace-layout-load-ties'
import type { LoadedWorkspaceLayout } from './workspace-layout-load-types'
import { nameBasedLoadContext } from './workspace-layout-minted-ids'
import { collectLayoutLeafIdsInOrder } from '../terminal-topology/terminal-pane-tree'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../layout-owner-switch'
import { recordLayoutFallback } from '../layout-fallback-counters'
import type { WorkspaceLayoutModel } from '../workspace-layout-model'

export { viewRecordWorkspacesOf } from './window-view-record-workspaces'

type RecordMaps = {
  /** Workspace key → group id → the window's active and recent tabs. */
  groups: DesktopLayoutView['groups']
  /** Workspace key → tab id → when the window last focused it. */
  lastFocusedAt: DesktopLayoutView['lastFocusedAt']
  /** Workspace key → the window's unsaved editor drafts. */
  editorDrafts: DesktopLayoutView['editorDrafts']
  /** Terminal tab id → the pane the window focuses and expands. */
  panes: DesktopLayoutView['panes']
  /** Leaf id → the pane's scrollback, which the window saves (at shutdown too). */
  scrollback: LayoutContentFacts['scrollback']
  /** COMPAT(layout-owner) window-sourced for now: terminal tab id → live title and remount generation; main can own the titles. */
  terminalRows: LayoutContentFacts['terminalRows']
  /** COMPAT(layout-owner) window-sourced for now: workspace key → tab id → a non-terminal tab's label. */
  tabLabels: LayoutContentFacts['tabLabels']
  /** COMPAT(layout-owner) window-sourced for now: workspace key → browser tab id → live page state; moving to main. */
  browserTabs: LayoutContentFacts['browserTabs']
}

/** A map goes only when a saved field it is read from changed, so a save never resets the others. */
const MAP_SOURCES: { [Map in keyof RecordMaps]: readonly string[] } = {
  groups: ['tabGroups'],
  lastFocusedAt: ['unifiedTabs'],
  editorDrafts: ['openFilesByWorktree'],
  panes: ['terminalLayoutsByTabId'],
  scrollback: ['terminalLayoutsByTabId'],
  terminalRows: ['tabsByWorktree', 'unifiedTabs'],
  tabLabels: ['unifiedTabs', 'browserTabsByWorktree'],
  browserTabs: ['browserTabsByWorktree']
}
const RECORD_MAPS: readonly (keyof RecordMaps)[] = [
  'groups',
  'lastFocusedAt',
  'editorDrafts',
  'panes',
  'scrollback',
  'terminalRows',
  'tabLabels',
  'browserTabs'
]

export type WindowViewRecord = {
  /** The workspaces the record covers: each present map replaces main's entries for them. */
  workspaces: string[]
} & Partial<RecordMaps>

function terminalTabIds(layout: WorkspaceLayoutModel, keys: readonly string[]): string[] {
  return keys.flatMap((key) =>
    (layout.workspaces[key]?.tabs ?? []).flatMap((tab) =>
      tab.kind === 'terminal' ? [tab.entityId] : []
    )
  )
}

function leafIds(layout: WorkspaceLayoutModel, keys: readonly string[]): string[] {
  return keys.flatMap((key) =>
    (layout.workspaces[key]?.tabs ?? []).flatMap((tab) =>
      tab.kind === 'terminal' ? collectLayoutLeafIdsInOrder(tab.panes.root) : []
    )
  )
}

export type WindowViewRecordMapName = keyof RecordMaps

/** The view/fact map names actually present on `record`. */
export function presentViewRecordMaps(record: WindowViewRecord): WindowViewRecordMapName[] {
  return RECORD_MAPS.filter((map) => record[map] !== undefined)
}

function picked<T>(record: Record<string, T>, keys: readonly string[]): Record<string, T> {
  const out: Record<string, T> = {}
  for (const key of keys) {
    if (Object.hasOwn(record, key)) {
      setSafeProp(out, key, record[key]!)
    }
  }
  return out
}

/** The window's own load of the workspaces (a slice when one is exact), or all of them. */
function loadWindowWorkspaces(
  hostId: ExecutionHostId,
  session: WorkspaceSessionState,
  workspaces: readonly string[] | null,
  options?: { skipSlice?: boolean }
): LoadedWorkspaceLayout {
  const context = nameBasedLoadContext()
  if (options?.skipSlice) {
    return loadWorkspaceLayoutWithoutReport(hostId, session, context)
  }
  const tied = workspaces
    ? tieWorkspaces([session], workspaces, [], hostId, { adaptiveCap: true })
    : null
  const slice = tied ? loadTiedSlice(hostId, session, tied, context, { forRead: true }) : null
  if (!slice) {
    recordLayoutFallback('window_view_record.whole_loader_load')
  }
  return slice?.loaded ?? loadWorkspaceLayoutWithoutReport(hostId, session, context)
}

/** Extract `maps` for `covered` workspaces directly from an already-loaded layout. */
function windowViewRecordFromLoaded(
  loaded: LoadedWorkspaceLayout,
  covered: readonly string[],
  maps: readonly WindowViewRecordMapName[] = RECORD_MAPS
): WindowViewRecord {
  const { layout, desktopView, facts } = loaded
  const needRows = maps.includes('panes') || maps.includes('terminalRows')
  const rows = needRows ? terminalTabIds(layout, covered) : []
  const entries = maps.map((map): [WindowViewRecordMapName, unknown] => {
    const val =
      map === 'panes'
        ? picked(desktopView.panes, rows)
        : map === 'terminalRows'
          ? picked(facts.terminalRows, rows)
          : map === 'scrollback'
            ? picked(facts.scrollback, leafIds(layout, covered))
            : picked<unknown>(
                map === 'tabLabels' || map === 'browserTabs' ? facts[map] : desktopView[map],
                covered
              )
    return [map, val]
  })
  return { workspaces: [...covered], ...Object.fromEntries(entries) }
}

/**
 * The window's view of these workspaces (null: every workspace), from the window's own copy of the partition.
 * `changed`: the saved fields this save changed; only maps read from them go (null: every map).
 */
export function windowViewRecordOf(
  hostId: ExecutionHostId,
  session: WorkspaceSessionState,
  workspaces: readonly string[] | null,
  changed: ReadonlySet<string> | null = null,
  options?: {
    skipSlice?: boolean
    maps?: readonly WindowViewRecordMapName[]
  }
): WindowViewRecord {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return { workspaces: [] }
  }
  const keys = workspaces ? [...workspaces] : null
  const maps =
    options?.maps ??
    RECORD_MAPS.filter((map) => !changed || MAP_SOURCES[map].some((field) => changed.has(field)))
  if (maps.length === 0 && keys) {
    return { workspaces: keys }
  }
  const loaded = loadWindowWorkspaces(hostId, session, keys, options)
  const covered = keys ?? [
    ...new Set([
      ...Object.keys(loaded.layout.workspaces),
      ...Object.keys(session.lastVisitedAtByWorktreeId ?? {})
    ])
  ]
  return windowViewRecordFromLoaded(loaded, covered, maps)
}

function replaced<T>(
  record: Record<string, T>,
  dropped: readonly string[],
  added: Record<string, T>
): Record<string, T> {
  const next = { ...record }
  for (const key of dropped) {
    delete next[key]
  }
  for (const [key, value] of Object.entries(added)) {
    setSafeProp(next, key, value)
  }
  return next
}

/** Main's load with the record's workspaces showing the window's view and facts it sent, and the save's selection fields. */
export function withWindowViewRecord(
  loaded: LoadedWorkspaceLayout,
  record: WindowViewRecord,
  saved: WorkspaceSessionState
): LoadedWorkspaceLayout {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return loaded
  }
  const keys = record.workspaces
  const rows = terminalTabIds(loaded.layout, keys)
  const leaves = leafIds(loaded.layout, keys)
  const { desktopView: view, facts } = loaded
  const with_ = <T>(
    current: Record<string, T>,
    dropped: readonly string[],
    sent?: Record<string, T>
  ) => (sent ? replaced(current, dropped, sent) : current)
  return {
    ...loaded,
    desktopView: {
      ...view,
      ...pickStoredFields(saved, VIEW_SESSION_FIELDS),
      groups: with_(view.groups, keys, record.groups),
      lastFocusedAt: with_(view.lastFocusedAt, keys, record.lastFocusedAt),
      editorDrafts: with_(view.editorDrafts, keys, record.editorDrafts),
      panes: with_(view.panes, rows, record.panes)
    },
    facts: {
      ...facts,
      scrollback: with_(facts.scrollback, leaves, record.scrollback),
      terminalRows: with_(facts.terminalRows, rows, record.terminalRows),
      tabLabels: with_(facts.tabLabels, keys, record.tabLabels),
      browserTabs: with_(facts.browserTabs, keys, record.browserTabs)
    }
  }
}

const WORKSPACE_KEYED_RECORD_MAPS: ReadonlySet<keyof RecordMaps> = new Set([
  'groups',
  'lastFocusedAt',
  'editorDrafts',
  'tabLabels',
  'browserTabs'
])

/**
 * The saved fields and keys whose sent facts main did not keep (a tab main does not hold yet): the window sends them
 * again. `kept`: main's own record of the same workspaces after the write.
 */
export function unkeptViewRecordEntries(
  record: WindowViewRecord,
  kept: WindowViewRecord
): Record<string, string[]> {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return {}
  }
  const unkept: Record<string, Set<string>> = {}
  const add = (field: string, keys: readonly string[]) => {
    const set = (unkept[field] ??= new Set())
    keys.forEach((key) => set.add(key))
  }
  for (const map of RECORD_MAPS) {
    const sent: Record<string, unknown> | undefined = record[map]
    if (!sent) {
      continue
    }
    const stored: Record<string, unknown> = kept[map] ?? {}
    const diffKeys: string[] = []
    for (const key of Object.keys(sent)) {
      if (!Object.hasOwn(stored, key) || !structuralValuesEqual(sent[key], stored[key])) {
        diffKeys.push(key)
      }
    }
    if (diffKeys.length === 0) {
      continue
    }
    for (const field of MAP_SOURCES[map]) {
      if (WORKSPACE_KEYED_RECORD_MAPS.has(map) || map === 'panes') {
        add(field, diffKeys)
      } else {
        add(
          field,
          field === 'terminalLayoutsByTabId' ? Object.keys(record.panes ?? sent) : record.workspaces
        )
      }
    }
  }
  return Object.fromEntries(Object.entries(unkept).map(([field, keys]) => [field, [...keys]]))
}

const isMap = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** A record a window sent over IPC, or undefined when it is not one. */
export function parseWindowViewRecord(value: unknown): WindowViewRecord | undefined {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return undefined
  }
  if (
    !isMap(value) ||
    !Array.isArray(value.workspaces) ||
    !value.workspaces.every((key) => typeof key === 'string') ||
    !RECORD_MAPS.every((field) => value[field] === undefined || isMap(value[field]))
  ) {
    return undefined
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: checked shape; entry values are the window's own view records, written as stored records.
  return value as WindowViewRecord
}
