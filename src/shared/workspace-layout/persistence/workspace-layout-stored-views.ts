// Shared per-workspace view and content-fact extraction used by both the Loader and renderer view-record saves.

import type { BrowserWorkspace } from '../../browser/workspaces/browser-workspace-types'
import type {
  PersistedOpenFile,
  WorkspaceSessionState
} from '../../workspace-session/workspace-session-state-types'
import type { LayoutEditorView } from '../editor-tabs/layout-editor-view'
import { restoresSavedContentTab } from '../editor-tabs/saved-editor-tab-restore'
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
import { foldDuplicateEditorTabs } from './workspace-layout-load-tabs'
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

const EMPTY_SAVED_EDIT_PATHS: ReadonlySet<string> = new Set()

function selectRetainableEntries(
  entries: readonly Tab[],
  rowByEntity: ReadonlyMap<string, TerminalTab> | null,
  excluded?: ReadonlySet<Tab>
): Tab[] {
  const seenIds = new Set<string>()
  const mergedRows = new Set<string>()
  const kept: Tab[] = []
  for (const entry of entries) {
    if (excluded?.has(entry) || seenIds.has(entry.id)) {
      continue
    }
    if (entry.contentType === 'terminal' && rowByEntity) {
      const row = rowByEntity.get(entry.entityId)
      if (!row || mergedRows.has(row.id)) {
        continue
      }
      mergedRows.add(row.id)
    }
    seenIds.add(entry.id)
    kept.push(entry)
  }
  return kept
}

/** What a load with main's views drops: transient tabs without a held view, then copies of a kept tab. */
export function resolveViewedEditorTabs(
  entries: readonly Tab[],
  views: Readonly<Record<string, LayoutEditorView>> | undefined,
  rows?: readonly TerminalTab[]
): {
  pruned: ReadonlySet<Tab>
  retained: Tab[]
  aliases: Map<string, string>
  aliasedEntries: ReadonlySet<Tab>
} {
  const hasView = (tab: Tab): boolean => ownEntry(views, tab.id) !== undefined
  const pruned = new Set(
    entries.filter(
      (entry) =>
        entry.contentType !== 'terminal' &&
        !restoresSavedContentTab(entry, EMPTY_SAVED_EDIT_PATHS, () => hasView(entry))
    )
  )
  const rowByEntity = rows ? new Map(rows.map((row) => [row.id, row])) : null
  const retained = selectRetainableEntries(entries, rowByEntity, pruned)
  const { aliases, aliasedEntries } = foldDuplicateEditorTabs(retained, hasView)
  return { pruned, retained, aliases, aliasedEntries }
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
  const rowByEntity = new Map(rows.map((row) => [row.id, row]))
  const merged = new Set<string>()
  const tabIds = new Set<string>()
  const browserEntities = new Set<string>()
  const unified: ResolvedStoredTab[] = []

  // Prune transient tabs only when loading with main’s views; loads without views retain all stored tabs.
  const viewsOf = options.editorViewsOf
  let pruned: ReadonlySet<Tab> | null = null
  let retained: Tab[]
  let aliases: Map<string, string>
  let aliasedEntries: ReadonlySet<Tab>
  if (viewsOf) {
    ;({ pruned, retained, aliases, aliasedEntries } = resolveViewedEditorTabs(
      unifiedEntries,
      viewsOf(key),
      rows
    ))
  } else {
    retained = selectRetainableEntries(unifiedEntries, rowByEntity)
    ;({ aliases, aliasedEntries } = foldDuplicateEditorTabs(retained))
  }

  for (const entry of retained) {
    if (aliasedEntries.has(entry)) {
      continue
    }
    if (entry.contentType === 'terminal') {
      const row = rowByEntity.get(entry.entityId)!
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

  for (const record of ownEntry(session.browserTabsByWorktree, key) ?? []) {
    if (browserEntities.has(record.id)) {
      continue
    }
    const id = options.mintId(`browser-tab:${record.id}`)
    browserEntities.add(record.id)
    tabIds.add(id)
    orphanBrowsers.push({ id, record })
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

  return {
    aliases,
    unified,
    orphanBrowsers,
    unmergedTerminals,
    subsumed,
    prunedTransientTabs: (pruned?.size ?? 0) > 0
  }
}
