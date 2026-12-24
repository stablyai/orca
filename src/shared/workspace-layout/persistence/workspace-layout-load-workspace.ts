import { checkRunDetailsOwnerScope } from '../../source-control/checks/check-run-details-owner-scope'
import type { Tab } from '../tab-groups/tab-types'
import { normalizeLegacyChatGroupReferences } from './legacy-chat-tab-group-references'
import { normalizeTerminalLayoutPtyOwnership } from '../terminal-topology/terminal-layout-pty-ownership'
import { sanitizeTerminalLayoutPaneTitles } from '../terminal-topology/terminal-pane-title-sanitization'
import type { TerminalLayoutSnapshot, TerminalTab } from '../terminal-tab-types'
import type { WorkspaceSessionState } from '../../workspace-session/workspace-session-state-types'
import { childRecord, pickStoredFields } from './stored-record-fields'
import { resolveGroupOrder, type OrderCandidate } from './workspace-layout-load-order'
import { resolveTabGroupOwners } from '../tab-groups/tab-group-owners'
import {
  loadBrowserTabs,
  loadEditorFiles,
  resolveWorktreeId
} from './workspace-layout-load-records'
import { loadContentTab, loadTerminalTab } from './workspace-layout-load-tabs'
import {
  readStoredGroupViews,
  readStoredTerminalRowFacts,
  resolveStoredWorkspaceTabs
} from './workspace-layout-stored-views'
import type { WorkspaceLoadArgs } from './workspace-layout-load-types'
import type { LayoutTab, LayoutTerminalTab, WorkspaceLayout } from '../workspace-layout-model'
import { pruneGroupLayout } from '../../workspace-session/workspace-session-terminal-tab-close'
import { placeHeldEmptyGroups } from '../tab-groups/held-empty-groups'
import { normalizeTabFolders, renameTabFolderMembers } from '../tab-groups/tab-folders'

function takeRows({ session, key, terminalHomes }: WorkspaceLoadArgs) {
  const rows: TerminalTab[] = []
  const local = new Set<string>()
  for (const row of session.tabsByWorktree?.[key] ?? []) {
    if (local.has(row.id) || terminalHomes.get(row.id) !== key) {
      continue
    }
    local.add(row.id)
    rows.push(row)
  }
  return rows
}

type WorkspaceReadArgs = WorkspaceLoadArgs & {
  recordedLeafId: (tabId: string) => string | undefined
}

/**
 * A row saved before pane layouts existed becomes a one-pane tab bound to the row's terminal,
 * as today's window restores it; the pane reuses the leaf the records name, else a new one.
 */
function legacyLayout(row: TerminalTab, args: WorkspaceReadArgs): TerminalLayoutSnapshot {
  const leafId = args.recordedLeafId(row.id) ?? args.context.mintLeafId(`leaf:${row.id}`)
  return {
    root: { type: 'leaf', leafId },
    activeLeafId: leafId,
    expandedLeafId: null,
    ...(row.ptyId ? { ptyIdsByLeafId: { [leafId]: row.ptyId } } : {})
  }
}

function loadPanes(
  session: WorkspaceSessionState,
  row: TerminalTab,
  tab: Omit<LayoutTerminalTab, 'panes'>,
  args: WorkspaceReadArgs,
  entry: Tab | undefined
): LayoutTerminalTab {
  const stored = session.terminalLayoutsByTabId?.[tab.entityId] ?? legacyLayout(row, args)
  // Match window restore: one pane per terminal; discard lone-pane titles that repeat the tab name.
  const layout = sanitizeTerminalLayoutPaneTitles(
    normalizeTerminalLayoutPtyOwnership(stored).snapshot,
    {
      ...row,
      // The tab-bar label is live; it also fills a missing quick-command label.
      title: entry?.label ?? row.title,
      quickCommandLabel: row.quickCommandLabel?.trim() || entry?.quickCommandLabel?.trim()
    }
  )
  args.layouts.set(tab.entityId, layout)
  return { ...tab, panes: { root: layout.root, ...pickStoredFields(layout, ['chatLeafId']) } }
}

function loadTabs(args: WorkspaceReadArgs): {
  tabs: LayoutTab[]
  candidates: OrderCandidate[]
  aliases: ReadonlyMap<string, string>
} {
  const { session, key } = args
  const resolved = resolveStoredWorkspaceTabs(session, key, takeRows(args), args.context)
  if (resolved.prunedTransientTabs) {
    args.onTransientTabPruned?.()
  }
  const tabs: LayoutTab[] = []
  const candidates: OrderCandidate[] = []
  const tabIds = new Set<string>()
  const addTerminal = (row: TerminalTab, entry: Tab | undefined): void => {
    const tab = loadPanes(session, row, loadTerminalTab(row, entry), args, entry)
    if (tabIds.has(tab.id)) {
      tab.id = args.context.mintId(`tab:${row.id}`)
    }
    tabIds.add(tab.id)
    tabs.push(tab)
    args.facts.terminalRows[row.id] = readStoredTerminalRowFacts(row, entry)
    candidates.push({
      id: tab.id,
      groupId: entry?.groupId,
      tabBarSortOrder: entry?.sortOrder,
      rowSortOrder: row.sortOrder,
      createdAt: tab.createdAt
    })
  }
  for (const item of resolved.unified) {
    if (item.kind === 'terminal') {
      addTerminal(item.row, item.entry)
    } else {
      tabs.push(loadContentTab(item.entry))
      tabIds.add(item.entry.id)
      candidates.push({
        id: item.entry.id,
        groupId: item.entry.groupId,
        tabBarSortOrder: item.entry.sortOrder,
        createdAt: item.entry.createdAt
      })
      childRecord(args.facts.tabLabels, key)[item.entry.id] = item.entry.label
    }
    if (item.entry.lastFocusedAt !== undefined) {
      childRecord(args.view.lastFocusedAt, key)[item.entry.id] = item.entry.lastFocusedAt
    }
  }
  // Match window browser hydration: append orphaned browser records to the retained active group so the window never invents an unknown ID.
  if (resolved.orphanBrowsers.length > 0) {
    const storedGroups = session.tabGroups?.[key] ?? []
    const heldGroupIds = new Set(resolveTabGroupOwners(candidates, storedGroups).values())
    const savedActive = session.activeGroupIdByWorktree?.[key]
    const activeGroupId =
      savedActive && heldGroupIds.has(savedActive)
        ? savedActive
        : storedGroups.find((group) => heldGroupIds.has(group.id))?.id
    for (const { id, record } of resolved.orphanBrowsers) {
      tabs.push({
        id,
        kind: 'browser',
        entityId: record.id,
        createdAt: record.createdAt,
        customTitle: null,
        color: null
      })
      tabIds.add(id)
      childRecord(args.facts.tabLabels, key)[id] = record.title
      candidates.push({
        id,
        groupId: activeGroupId,
        createdAt: record.createdAt
      })
    }
  }
  for (const { rowId, canonicalTabId } of resolved.subsumed) {
    args.canonicalTabIdBySubsumedTabId.set(rowId, canonicalTabId)
  }
  for (const row of resolved.unmergedTerminals) {
    addTerminal(row, undefined)
  }
  return { tabs, candidates, aliases: resolved.aliases }
}

export function loadWorkspace(
  args: WorkspaceLoadArgs,
  recordedLeafId: (tabId: string) => string | undefined
): WorkspaceLayout {
  const { session, key, view } = args
  const worktreeId = resolveWorktreeId(args)
  const loadedTabs = loadTabs({ ...args, recordedLeafId })
  const { tabs, aliases } = loadedTabs
  const { storedGroups, candidates } = normalizeLegacyChatGroupReferences(
    tabs,
    loadedTabs.candidates,
    session.tabGroups?.[key] ?? []
  )
  if (storedGroups.length > 0) {
    readStoredGroupViews(storedGroups, aliases, childRecord(view.groups, key))
  }
  const pinned = new Set(tabs.flatMap((tab) => (tab.isPinned ? [tab.id] : [])))
  const groups = resolveGroupOrder({
    storedGroups,
    candidates,
    workspaceKey: key,
    mintId: args.context.mintId
  }).map((group) => {
    // Members follow a folded duplicate to the tab that stands for it, as the window's restore does.
    const folders =
      group.folders && renameTabFolderMembers(group.folders, (tabId) => aliases.get(tabId) ?? tabId)
    return normalizeTabFolders(folders ? { ...group, folders } : group, (tabId) =>
      pinned.has(tabId)
    )
  })
  const workspace: WorkspaceLayout = { worktreeId, tabs, groups }
  const groupLayout = pruneGroupLayout(
    session.tabGroupLayouts?.[key],
    new Set(groups.map((group) => group.id))
  )
  if (groupLayout) {
    workspace.groupLayout = groupLayout
  }
  const editorFiles = loadEditorFiles(args, tabs, worktreeId)
  if (editorFiles) {
    workspace.editorFiles = editorFiles
  }
  const browserTabs = loadBrowserTabs(args)
  if (browserTabs) {
    workspace.browserTabs = browserTabs
  }
  const editorViews = loadEditorViews(args, tabs)
  if (editorViews) {
    const storedTabById = new Map<string, Tab>()
    for (const entry of session.unifiedTabs?.[key] ?? []) {
      if (!storedTabById.has(entry.id)) {
        storedTabById.set(entry.id, entry)
      }
    }
    for (const tab of tabs) {
      const editorView = editorViews[tab.id]
      const prefix = `${worktreeId}::check-details::`
      if (tab.kind !== 'check-details' || !editorView || !tab.entityId.startsWith(prefix)) {
        continue
      }
      const entry = storedTabById.get(tab.id)
      const scope = checkRunDetailsOwnerScope(
        entry?.executionHostId ?? args.hostId,
        editorView.file.runtimeEnvironmentId
      )
      if (scope) {
        // Keep tab IDs stable so group order, active selection and recent tabs still name the same tab.
        tab.entityId = `${worktreeId}::check-details@${scope}::${tab.entityId.slice(prefix.length)}`
        editorViews[tab.id] = {
          ...editorView,
          file: { ...editorView.file, filePath: tab.entityId }
        }
      }
    }
    workspace.editorViews = editorViews
  }
  const heldEmpty = args.context.emptyGroupsOf?.(key)
  return placeHeldEmptyGroups(workspace, heldEmpty).workspace
}

export function loadEditorViews(
  args: Pick<WorkspaceLoadArgs, 'context' | 'key'>,
  tabs: WorkspaceLayout['tabs']
): WorkspaceLayout['editorViews'] {
  const held = args.context.editorViewsOf?.(args.key)
  if (!held) {
    return undefined
  }
  const views = Object.fromEntries(
    tabs.flatMap((tab) => {
      const view = tab.kind === 'terminal' ? undefined : held[tab.id]
      return view ? [[tab.id, view] as const] : []
    })
  )
  return Object.keys(views).length > 0 ? views : undefined
}
