// A terminal tab's compatible session.tabs rows from main's layout record and pane view.

import {
  applyPlainShellDisambiguation,
  disambiguatePlainShellTabTitles,
  type PlainShellDisambiguatedLabel
} from '../tab-groups/tab-title-resolution'
import type { RuntimeMobileSessionTerminalTab } from '../../remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import type { TerminalLayoutSnapshot } from '../terminal-tab-types'
import { terminalRowId } from './old-client-session-row-ids'
import { collectLayoutLeafIdsInOrder } from '../terminal-topology/terminal-pane-tree'
import type { DesktopLayoutView, LayoutContentFacts } from '../persistence/workspace-layout-beside'
import type { LayoutTerminalTab, WorkspaceLayout } from '../workspace-layout-model'

export type TerminalRowScope = {
  workspace: WorkspaceLayout
  view: Pick<DesktopLayoutView, 'panes'>
  facts: Pick<LayoutContentFacts, 'terminalRows'>
  activeTabId: string | null
  generatedTitlesEnabled: boolean
  disambiguatedTerminalTitles: Map<string, PlainShellDisambiguatedLabel>
}

export function disambiguateProjectedTerminalTitles(
  workspace: WorkspaceLayout,
  facts: Pick<LayoutContentFacts, 'terminalRows'>,
  generatedTitlesEnabled: boolean
): Map<string, PlainShellDisambiguatedLabel> {
  return disambiguatePlainShellTabTitles(
    workspace.tabs.flatMap((tab) =>
      tab.kind === 'terminal'
        ? [
            {
              ...tab,
              id: tab.entityId,
              title:
                facts.terminalRows[tab.entityId]?.title ?? tab.terminal.defaultTitle ?? 'Terminal',
              defaultTitle: tab.terminal.defaultTitle,
              launchAgent: tab.terminal.launchAgent,
              startupCwd: tab.terminal.startupCwd,
              worktreeId: workspace.worktreeId
            }
          ]
        : []
    ),
    generatedTitlesEnabled
  )
}

export function terminalRows(
  tab: LayoutTerminalTab,
  scope: TerminalRowScope
): RuntimeMobileSessionTerminalTab[] {
  const leafIds = collectLayoutLeafIdsInOrder(tab.panes.root)
  const leaves = scope.workspace.leaves ?? {}
  const paneView = scope.view.panes[tab.entityId]
  const activeLeafId = paneView?.activeLeafId ?? leafIds[0] ?? null
  const ptyIdsByLeafId = recordOf(leafIds, (leafId) => leaves[leafId]?.ptyId)
  const titlesByLeafId = recordOf(leafIds, (leafId) => leaves[leafId]?.title)
  const parentLayout: TerminalLayoutSnapshot = {
    root: tab.panes.root,
    activeLeafId,
    expandedLeafId: paneView?.expandedLeafId ?? null,
    ...(tab.panes.chatLeafId ? { chatLeafId: tab.panes.chatLeafId } : {}),
    ...(ptyIdsByLeafId ? { ptyIdsByLeafId } : {}),
    ...(titlesByLeafId ? { titlesByLeafId } : {})
  }
  // Tab-wide title/launch evidence applies only to the focused sole pane, matching window publication.
  const root = tab.panes.root
  const tabWide = root?.type === 'leaf' && activeLeafId === root.leafId
  const liveTitle =
    scope.facts.terminalRows[tab.entityId]?.title ?? tab.terminal.defaultTitle ?? 'Terminal'
  return leafIds.map((leafId) => {
    const leaf = leaves[leafId]
    const paneTitle = leaf?.title?.trim() || undefined
    // Custom tab title wins over the sole pane title (#19582); split panes keep their own titles.
    const title = tabWide
      ? applyPlainShellDisambiguation(
          {
            ...tab,
            title: paneTitle ?? liveTitle,
            defaultTitle: tab.terminal.defaultTitle,
            launchAgent: tab.terminal.launchAgent,
            startupCwd: tab.terminal.startupCwd,
            worktreeId: scope.workspace.worktreeId
          },
          scope.generatedTitlesEnabled,
          scope.disambiguatedTerminalTitles.get(tab.entityId),
          paneTitle ?? liveTitle
        )
      : (paneTitle ?? 'Terminal')
    return {
      type: 'terminal',
      id: terminalRowId(tab.entityId, leafId),
      title,
      // Send cleared names as null; paired desktops read absence as keep mine.
      customTitle: tab.customTitle?.trim() || null,
      ...(tabWide && tab.quickCommandLabel?.trim()
        ? { quickCommandLabel: tab.quickCommandLabel.trim() }
        : {}),
      ...(tabWide && tab.aiVaultTitle?.title.trim() ? { aiVaultTitle: tab.aiVaultTitle } : {}),
      ...(tabWide && scope.generatedTitlesEnabled && tab.generatedTitle?.trim()
        ? { generatedTitle: tab.generatedTitle.trim() }
        : {}),
      parentTabId: tab.entityId,
      leafId,
      ...(leaf?.ptyId ? { ptyId: leaf.ptyId } : {}),
      ...(leaf?.incarnationId ? { incarnationId: leaf.incarnationId } : {}),
      ...(tabWide && tab.terminal.launchAgent ? { launchAgent: tab.terminal.launchAgent } : {}),
      ...(tab.terminal.parentSessionId ? { parentSessionId: tab.terminal.parentSessionId } : {}),
      ...(tab.terminal.parentSessionTitle
        ? { parentSessionTitle: tab.terminal.parentSessionTitle }
        : {}),
      ...(tab.terminal.parentSessionKeepOpen ? { parentSessionKeepOpen: true as const } : {}),
      ...(tab.terminal.startupCwd ? { startupCwd: tab.terminal.startupCwd } : {}),
      parentLayout,
      ...(tab.color != null ? { color: tab.color } : {}),
      ...(tab.isPinned ? { isPinned: true } : {}),
      ...(tab.viewMode ? { viewMode: tab.viewMode } : {}),
      isActive: scope.activeTabId === tab.id && leafId === activeLeafId
    }
  })
}

function recordOf(
  keys: string[],
  read: (key: string) => string | undefined
): Record<string, string> | undefined {
  const entries = keys.flatMap((key) => {
    const value = read(key)
    return value ? [[key, value] as const] : []
  })
  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}
