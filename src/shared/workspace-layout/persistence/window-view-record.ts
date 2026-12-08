// What a window's saves carry for workspaces main owns: the window's own view (selection, focus, drafts) and the facts
// it reports, per changed workspace. Main writes them into its own layout records; it never loads the window's layout.

import type { ExecutionHostId } from '../../execution-host/execution-host'
import type { WorkspaceSessionEntriesPatch } from '../../workspace-session/workspace-session-entries-patch'
import type {
  WorkspaceSessionPatch,
  WorkspaceSessionState
} from '../../workspace-session/workspace-session-state-types'
import {
  VIEW_SESSION_FIELDS,
  type DesktopLayoutView,
  type LayoutContentFacts
} from './workspace-layout-beside'
import { pickStoredFields } from './stored-record-fields'
import { structuralValuesEqual } from '../../collections/structural-value-equality'
import { loadWorkspaceLayoutWithoutReport } from './workspace-layout-load'
import { loadTiedSlice, tieWorkspaces } from './workspace-layout-load-ties'
import type { LoadedWorkspaceLayout } from './workspace-layout-load-types'
import { nameBasedLoadContext } from './workspace-layout-minted-ids'
import { collectLayoutLeafIdsInOrder } from '../terminal-topology/terminal-pane-tree'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../layout-owner-switch'
import { recordLayoutFallback } from '../layout-fallback-counters'
import type { WorkspaceLayoutModel } from '../workspace-layout-model'

/** Layout fields keyed by workspace key; terminal layouts are keyed by their row (terminal tab) id. */
const WORKSPACE_KEYED: readonly string[] = [
  'tabsByWorktree',
  'unifiedTabs',
  'tabGroups',
  'tabGroupLayouts',
  'openFilesByWorktree',
  'browserTabsByWorktree'
]
const ROW_KEYED: readonly string[] = ['terminalLayoutsByTabId']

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

function picked<T>(record: Record<string, T>, keys: readonly string[]): Record<string, T> {
  const out: Record<string, T> = {}
  for (const key of keys) {
    if (Object.hasOwn(record, key)) {
      Object.defineProperty(out, key, {
        value: record[key],
        enumerable: true,
        configurable: true,
        writable: true
      })
    }
  }
  return out
}

/** The window's own load of the workspaces (a slice when one is exact), or all of them. */
function loadWindowWorkspaces(
  hostId: ExecutionHostId,
  session: WorkspaceSessionState,
  workspaces: readonly string[] | null,
  alreadySliced = false
): LoadedWorkspaceLayout {
  const context = nameBasedLoadContext()
  if (alreadySliced) {
    return loadWorkspaceLayoutWithoutReport(hostId, session, context)
  }
  const tied = workspaces ? tieWorkspaces([session], workspaces, [], hostId) : null
  const slice = tied ? loadTiedSlice(hostId, session, tied, context, { forRead: true }) : null
  if (!slice) {
    recordLayoutFallback('window_view_record.whole_loader_load')
  }
  return slice?.loaded ?? loadWorkspaceLayoutWithoutReport(hostId, session, context)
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
  options?: { alreadySliced?: boolean }
): WindowViewRecord {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return { workspaces: [] }
  }
  const keys = workspaces ? [...workspaces] : null
  const maps = RECORD_MAPS.filter(
    (map) => !changed || MAP_SOURCES[map].some((field) => changed.has(field))
  )
  if (maps.length === 0 && keys) {
    return { workspaces: keys }
  }
  const { layout, desktopView, facts } = loadWindowWorkspaces(
    hostId,
    session,
    keys,
    options?.alreadySliced === true
  )
  // Every workspace includes one known only by a visit, whose owner rows main keeps.
  const covered = keys ?? [
    ...new Set([
      ...Object.keys(layout.workspaces),
      ...Object.keys(session.lastVisitedAtByWorktreeId ?? {})
    ])
  ]
  const rows = terminalTabIds(layout, covered)
  const all: RecordMaps = {
    groups: picked(desktopView.groups, covered),
    lastFocusedAt: picked(desktopView.lastFocusedAt, covered),
    editorDrafts: picked(desktopView.editorDrafts, covered),
    panes: picked(desktopView.panes, rows),
    scrollback: picked(facts.scrollback, leafIds(layout, covered)),
    terminalRows: picked(facts.terminalRows, rows),
    tabLabels: picked(facts.tabLabels, covered),
    browserTabs: picked(facts.browserTabs, covered)
  }
  return Object.assign({ workspaces: covered }, ...maps.map((map) => ({ [map]: all[map] })))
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
    Object.defineProperty(next, key, {
      value,
      enumerable: true,
      configurable: true,
      writable: true
    })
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
    const stored: Record<string, unknown> = kept[map] ?? {}
    if (!sent || structuralValuesEqual(sent, picked(stored, Object.keys(sent)))) {
      continue
    }
    for (const field of MAP_SOURCES[map]) {
      add(
        field,
        field === 'terminalLayoutsByTabId' ? Object.keys(record.panes ?? sent) : record.workspaces
      )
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

/**
 * The workspaces a window's entries patch changed layout records of or visited, which its view record covers; null
 * when a layout field went whole. `window`: the window's own copy of the partition, which says where each row is listed.
 */
export function viewRecordWorkspacesOf(
  windows: readonly WorkspaceSessionPatch[],
  patch: WorkspaceSessionEntriesPatch
): Set<string> | null {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return null
  }
  const changed = new Set<string>()
  if (
    Object.keys(patch.fields).some(
      (field) => WORKSPACE_KEYED.includes(field) || ROW_KEYED.includes(field)
    )
  ) {
    return null
  }
  // A visit keeps an empty workspace's owner rows, so a recorded close survives relaunch.
  for (const key of Object.keys(patch.fields.lastVisitedAtByWorktreeId ?? {})) {
    changed.add(key)
  }
  let listedIn: Map<string, string[]> | null = null
  for (const [field, changes] of Object.entries(patch.entries)) {
    const keys = [...Object.keys(changes?.set ?? {}), ...(changes?.remove ?? [])]
    if (WORKSPACE_KEYED.includes(field) || field === 'lastVisitedAtByWorktreeId') {
      keys.forEach((key) => changed.add(key))
    } else if (ROW_KEYED.includes(field)) {
      listedIn ??= workspacesListingRows(windows)
      for (const rowId of keys) {
        const homes = listedIn.get(rowId)
        if (!homes) {
          return null
        }
        homes.forEach((home) => changed.add(home))
      }
    }
  }
  return changed
}

/** Row id → every workspace whose rows list it in any of the copies: a row two workspaces list is changed in both. */
function workspacesListingRows(windows: readonly WorkspaceSessionPatch[]): Map<string, string[]> {
  const listed = new Map<string, string[]>()
  const lists = windows.flatMap((window) => Object.entries(window.tabsByWorktree ?? {}))
  for (const [key, rows] of lists) {
    for (const row of rows) {
      const homes = listed.get(row.id)
      if (!homes) {
        listed.set(row.id, [key])
      } else if (!homes.includes(key)) {
        homes.push(key)
      }
    }
  }
  return listed
}
