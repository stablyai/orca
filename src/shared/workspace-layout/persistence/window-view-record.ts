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
import { loadWorkspaceLayoutWithoutReport } from './workspace-layout-load'
import { loadTiedSlice, tieWorkspaces } from './workspace-layout-load-ties'
import type { LoadedWorkspaceLayout } from './workspace-layout-load-types'
import { nameBasedLoadContext } from './workspace-layout-minted-ids'
import { collectLayoutLeafIdsInOrder } from '../terminal-topology/terminal-pane-tree'
import type { WorkspaceLayoutModel } from '../workspace-layout-model'

/** Layout fields keyed by workspace key; terminal layouts are keyed by their row (terminal tab) id. */
const WORKSPACE_KEYED = new Set([
  'tabsByWorktree',
  'unifiedTabs',
  'tabGroups',
  'tabGroupLayouts',
  'openFilesByWorktree',
  'browserTabsByWorktree'
])
const ROW_KEYED = new Set(['terminalLayoutsByTabId'])

export type WindowViewRecord = {
  /** The workspaces the record covers: each one's view and facts replace main's. */
  workspaces: string[]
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
  workspaces: readonly string[] | null
): LoadedWorkspaceLayout {
  const context = nameBasedLoadContext()
  const tied = workspaces ? tieWorkspaces([session], workspaces, []) : null
  const slice = tied ? loadTiedSlice(hostId, session, tied, context) : null
  return slice?.loaded ?? loadWorkspaceLayoutWithoutReport(hostId, session, context)
}

/** The window's view of these workspaces (null: every workspace), from the window's own copy of the partition. */
export function windowViewRecordOf(
  hostId: ExecutionHostId,
  session: WorkspaceSessionState,
  workspaces: readonly string[] | null
): WindowViewRecord {
  const { layout, desktopView, facts } = loadWindowWorkspaces(hostId, session, workspaces)
  const keys = workspaces ? [...workspaces] : Object.keys(layout.workspaces)
  const rows = terminalTabIds(layout, keys)
  return {
    workspaces: keys,
    groups: picked(desktopView.groups, keys),
    lastFocusedAt: picked(desktopView.lastFocusedAt, keys),
    editorDrafts: picked(desktopView.editorDrafts, keys),
    panes: picked(desktopView.panes, rows),
    scrollback: picked(facts.scrollback, leafIds(layout, keys)),
    terminalRows: picked(facts.terminalRows, rows),
    tabLabels: picked(facts.tabLabels, keys),
    browserTabs: picked(facts.browserTabs, keys)
  }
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

/** Main's load with the record's workspaces showing the window's view and facts, and the save's selection fields. */
export function withWindowViewRecord(
  loaded: LoadedWorkspaceLayout,
  record: WindowViewRecord,
  saved: WorkspaceSessionState
): LoadedWorkspaceLayout {
  const keys = record.workspaces
  const rows = terminalTabIds(loaded.layout, keys)
  const { desktopView: view, facts } = loaded
  return {
    ...loaded,
    desktopView: {
      ...view,
      ...pickStoredFields(saved, VIEW_SESSION_FIELDS),
      groups: replaced(view.groups, keys, record.groups),
      lastFocusedAt: replaced(view.lastFocusedAt, keys, record.lastFocusedAt),
      editorDrafts: replaced(view.editorDrafts, keys, record.editorDrafts),
      panes: replaced(view.panes, rows, record.panes)
    },
    facts: {
      ...facts,
      scrollback: replaced(facts.scrollback, leafIds(loaded.layout, keys), record.scrollback),
      terminalRows: replaced(facts.terminalRows, rows, record.terminalRows),
      tabLabels: replaced(facts.tabLabels, keys, record.tabLabels),
      browserTabs: replaced(facts.browserTabs, keys, record.browserTabs)
    }
  }
}

const RECORD_MAPS = [
  'groups',
  'lastFocusedAt',
  'editorDrafts',
  'panes',
  'scrollback',
  'terminalRows',
  'tabLabels',
  'browserTabs'
] as const satisfies readonly (keyof WindowViewRecord)[]

const isMap = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** A record a window sent over IPC, or undefined when it is not one. */
export function parseWindowViewRecord(value: unknown): WindowViewRecord | undefined {
  if (
    !isMap(value) ||
    !Array.isArray(value.workspaces) ||
    !value.workspaces.every((key) => typeof key === 'string') ||
    !RECORD_MAPS.every((field) => isMap(value[field]))
  ) {
    return undefined
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: checked shape; entry values are the window's own view records, written as stored records.
  return value as WindowViewRecord
}

/** The workspaces a window's entries patch changed layout records of, which its view record covers; null when a layout field went whole. */
export function viewRecordWorkspacesOf(
  slice: WorkspaceSessionPatch,
  patch: WorkspaceSessionEntriesPatch
): Set<string> | null {
  const changed = new Set<string>()
  if (
    Object.keys(patch.fields).some((field) => WORKSPACE_KEYED.has(field) || ROW_KEYED.has(field))
  ) {
    return null
  }
  let homeOfRow: Map<string, string> | null = null
  for (const [field, changes] of Object.entries(patch.entries)) {
    const keys = [...Object.keys(changes?.set ?? {}), ...(changes?.remove ?? [])]
    if (WORKSPACE_KEYED.has(field)) {
      keys.forEach((key) => changed.add(key))
    } else if (ROW_KEYED.has(field)) {
      homeOfRow ??= new Map(
        Object.entries(slice.tabsByWorktree ?? {}).flatMap(([key, rows]) =>
          rows.map((row) => [row.id, key] as const)
        )
      )
      for (const rowId of keys) {
        const home = homeOfRow.get(rowId)
        if (home === undefined) {
          return null
        }
        changed.add(home)
      }
    }
  }
  return changed
}
