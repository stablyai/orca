// Shared per-workspace view and content-fact extraction used by both the Loader and renderer view-record saves.

import type { BrowserWorkspace } from '../../browser/workspaces/browser-workspace-types'
import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '../../workspace-session/workspace-session-state-types'
import { restoresSavedContentTab } from '../editor-tabs/saved-editor-tab-restore'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../layout-owner-switch'
import type { Tab, TabGroup } from '../tab-groups/tab-types'
import {
  readCanonicalPtyOwners,
  resolveCanonicalPtyClaim
} from '../terminal-topology/legacy-terminal-row-claims'
import type { TerminalLayoutSnapshot, TerminalTab } from '../terminal-tab-types'
import { omitStoredFields, pickStoredFields } from './stored-record-fields'
import {
  BROWSER_TAB_LAYOUT_FIELDS,
  BROWSER_TAB_WORKSPACE_FIELDS,
  EDITOR_DRAFT_FIELDS,
  type BrowserTabLiveState,
  type DesktopLayoutView,
  type EditorDraft,
  type PaneScrollback,
  type TerminalRowFacts
} from './workspace-layout-beside'
import { duplicateEditorTabAliases } from './workspace-layout-load-tabs'
import type { WorkspaceLayoutLoadContext } from './workspace-layout-load-types'

const ownEntry = <T>(record: Record<string, T> | undefined, key: string): T | undefined =>
  record && Object.hasOwn(record, key) ? record[key] : undefined

export function readStoredGroupViews(
  storedGroups: readonly TabGroup[],
  aliases: ReadonlyMap<string, string>,
  target: DesktopLayoutView['groups'][string]
): void {
  const kept = (tabId: string): string => aliases.get(tabId) ?? tabId
  for (const group of storedGroups) {
    const recent =
      aliases.size > 0 && group.recentTabIds
        ? { recentTabIds: group.recentTabIds.map(kept) }
        : group.recentTabIds
          ? { recentTabIds: [...group.recentTabIds] }
          : group
    const activeTabId = group.activeTabId && kept(group.activeTabId)
    target[group.id] ??= {
      activeTabId,
      ...pickStoredFields(recent, ['recentTabIds'])
    }
  }
}

export function readStoredEditorDraft(file: PersistedOpenFile): EditorDraft | null {
  const draft = pickStoredFields(file, EDITOR_DRAFT_FIELDS)
  return Object.keys(draft).length > 0 ? draft : null
}

export function readStoredBrowserTabState(tab: BrowserWorkspace): BrowserTabLiveState {
  return omitStoredFields(tab, [...BROWSER_TAB_LAYOUT_FIELDS, ...BROWSER_TAB_WORKSPACE_FIELDS])
}

export function readStoredTerminalRowFacts(
  row: TerminalTab,
  entry: Tab | undefined
): TerminalRowFacts {
  // Prefer the live tab-bar label over the row’s often-stale title.
  return {
    title: entry?.label ?? row.title,
    ...pickStoredFields(row, ['generation'])
  }
}

export function readStoredPaneScrollback(
  layout: TerminalLayoutSnapshot,
  leafId: string
): PaneScrollback | null {
  const buffer = ownEntry(layout.buffersByLeafId, leafId)
  const scrollbackRef = ownEntry(layout.scrollbackRefsByLeafId, leafId)
  if (buffer === undefined && scrollbackRef === undefined) {
    return null
  }
  return {
    ...(buffer !== undefined ? { buffer } : {}),
    ...(scrollbackRef !== undefined ? { scrollbackRef } : {})
  }
}

export type ResolvedStoredTab =
  | { kind: 'terminal'; row: TerminalTab; entry: Tab }
  | { kind: 'content'; entry: Tab & { contentType: Exclude<Tab['contentType'], 'terminal'> } }

export type ResolvedStoredWorkspaceTabs = {
  aliases: Map<string, string>
  unified: ResolvedStoredTab[]
  orphanBrowsers: { id: string; record: BrowserWorkspace }[]
  unmergedTerminals: TerminalTab[]
  subsumed: { rowId: string; canonicalTabId: string }[]
  prunedTransientTabs: boolean
}

/**
 * Single source of truth for resolving one workspace's stored tab-bar entries, orphaned browser records,
 * and unmerged/subsumed terminal rows. Used by both `loadTabs` and renderer view-record extraction.
 */
export function resolveStoredWorkspaceTabs(
  session: WorkspaceSessionState,
  key: string,
  rows: readonly TerminalTab[],
  options: Pick<WorkspaceLayoutLoadContext, 'mintId' | 'editorViewsOf'>
): ResolvedStoredWorkspaceTabs {
  const unifiedEntries = ownEntry(session.unifiedTabs, key) ?? []
  const aliases = duplicateEditorTabAliases(unifiedEntries)
  const rowByEntity = new Map(rows.map((row) => [row.id, row]))
  const merged = new Set<string>()
  const tabIds = new Set<string>()
  const browserEntities = new Set<string>()
  const unified: ResolvedStoredTab[] = []

  // Prune transient tabs only when loading with main’s views; loads without views retain all stored tabs.
  const viewsOf = ORCA_LAYOUT_OWNER_IS_MAIN ? options.editorViewsOf : undefined
  const savedEditFilePaths = viewsOf
    ? new Set((ownEntry(session.openFilesByWorktree, key) ?? []).map((file) => file.filePath))
    : null
  const viewedEntities = viewsOf
    ? new Set(
        unifiedEntries.flatMap((entry) => ((viewsOf(key) ?? {})[entry.id] ? [entry.entityId] : []))
      )
    : null

  let prunedTransientTabs = false
  for (const entry of unifiedEntries) {
    if (tabIds.has(entry.id) || aliases.has(entry.id)) {
      continue
    }
    if (
      viewsOf &&
      entry.contentType !== 'terminal' &&
      !restoresSavedContentTab(entry, savedEditFilePaths!, () =>
        viewedEntities!.has(entry.entityId)
      )
    ) {
      prunedTransientTabs = true
      continue
    }
    if (entry.contentType === 'terminal') {
      const row = rowByEntity.get(entry.entityId)
      if (!row || merged.has(row.id)) {
        continue
      }
      merged.add(row.id)
      tabIds.add(entry.id)
      unified.push({ kind: 'terminal', row, entry })
    } else {
      tabIds.add(entry.id)
      if (entry.contentType === 'browser') {
        browserEntities.add(entry.entityId)
      }
      unified.push({ kind: 'content', entry: { ...entry, contentType: entry.contentType } })
    }
  }

  const orphanBrowsers: { id: string; record: BrowserWorkspace }[] = []
  if (ORCA_LAYOUT_OWNER_IS_MAIN) {
    for (const record of ownEntry(session.browserTabsByWorktree, key) ?? []) {
      if (browserEntities.has(record.id)) {
        continue
      }
      const id = options.mintId(`browser-tab:${record.id}`)
      browserEntities.add(record.id)
      tabIds.add(id)
      orphanBrowsers.push({ id, record })
    }
  }

  const unmergedTerminals: TerminalTab[] = []
  const subsumed: { rowId: string; canonicalTabId: string }[] = []
  if (merged.size < rows.length) {
    // A row outside the tab bar whose every terminal a tab-bar tab holds is a stale copy of it.
    const canonical = readCanonicalPtyOwners(session, key, rows)
    for (const row of rows) {
      if (merged.has(row.id)) {
        continue
      }
      const claim = resolveCanonicalPtyClaim(session, row, canonical)
      if (claim.kind === 'subsumed') {
        subsumed.push({ rowId: row.id, canonicalTabId: claim.canonicalTabId })
      } else {
        unmergedTerminals.push(row)
      }
    }
  }

  return { aliases, unified, orphanBrowsers, unmergedTerminals, subsumed, prunedTransientTabs }
}
