// A browser tab's session.tabs row from main's record and saved page state.

import { redactBrowserMetadata } from '../../browser/browser-metadata-redaction'
import { remoteTabFaviconUrl } from '../../browser/browser-favicon-url'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../layout-owner-switch'
import type { RuntimeMobileSessionBrowserTab } from '../../remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import {
  BLANK_BROWSER_TAB_STATE,
  type LayoutContentFacts
} from '../persistence/workspace-layout-beside'
import type { LayoutContentTab, WorkspaceLayout } from '../workspace-layout-model'

export type BrowserRowScope = {
  key: string
  workspace: WorkspaceLayout
  facts: Pick<LayoutContentFacts, 'browserTabs'>
  activeTabId: string | null
}

export function browserRow(
  tab: LayoutContentTab,
  scope: BrowserRowScope
): RuntimeMobileSessionBrowserTab | null {
  const record = scope.workspace.browserTabs?.find((entry) => entry.id === tab.entityId)
  const live = scope.facts.browserTabs[scope.key]?.[tab.entityId] ?? BLANK_BROWSER_TAB_STATE
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    if (live.docLocation) {
      return null
    }
    return {
      type: 'browser',
      id: tab.id,
      title: live.title || live.url || 'Browser',
      browserWorkspaceId: tab.entityId,
      tabReference: { unifiedTabId: tab.id, kind: 'browser' },
      browserPageId: live.activePageId ?? record?.pageIds?.[0] ?? null,
      url: live.url || 'about:blank',
      loading: live.loading,
      canGoBack: live.canGoBack,
      canGoForward: live.canGoForward,
      loadError: live.loadError,
      color: tab.color ?? null,
      isPinned: tab.isPinned === true,
      isActive: scope.activeTabId === tab.id
    }
  }
  // Document grants are desktop-specific; older clients would incorrectly treat them as ordinary web pages.
  // A desktop-hosted page runs in that desktop's webview: its host's rows show it, never a blank one.
  if (live.docLocation || record?.clientHost) {
    return null
  }
  return redactBrowserMetadata<RuntimeMobileSessionBrowserTab>({
    type: 'browser',
    id: tab.id,
    title: live.title || live.url || 'Browser',
    browserWorkspaceId: tab.entityId,
    tabReference: { unifiedTabId: tab.id, kind: 'browser' },
    browserPageId: live.activePageId ?? record?.pageIds?.[0] ?? null,
    // A tab with no saved profile names none; a null one is the default profile.
    ...(record && record.sessionProfileId !== undefined
      ? { browserProfileId: record.sessionProfileId ?? 'default' }
      : {}),
    url: live.url || 'about:blank',
    loading: live.loading,
    canGoBack: live.canGoBack,
    canGoForward: live.canGoForward,
    faviconUrl: remoteTabFaviconUrl(live.faviconUrl),
    loadError: live.loadError,
    color: tab.color ?? null,
    isPinned: tab.isPinned === true,
    isActive: scope.activeTabId === tab.id
  })
}
