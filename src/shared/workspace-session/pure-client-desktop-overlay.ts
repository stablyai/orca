import type { BrowserPageAnnotation } from '../browser/element-grab/browser-grab-types'
import type { BrowserPage } from '../browser/workspaces/browser-workspace-types'
import type { PersistedOpenFile } from './workspace-session-state-types'

export type PureClientBrowserAnnotations = {
  readonly worktreeId: string
  readonly annotations: readonly BrowserPageAnnotation[]
}

export type PureClientDesktopBrowserTabMeta = {
  readonly sessionProfileId?: string | null
  readonly sessionPartition?: string | null
}

/** The tab each group shows in one workspace; the server's layout never carries it. */
export type PureClientTabSelection = {
  readonly activeGroupId?: string
  readonly groups: Readonly<
    Record<string, { readonly activeTabId: string; readonly recentTabIds: readonly string[] }>
  >
}

/** Desktop-only state for a pure-client paired server that never lives on the server:
 *  local webview pages (browserRuntimeEnvironmentId === null), unsaved editor drafts, browser annotations, and shown tabs. */
export type PureClientDesktopOverlay = {
  readonly browserPagesByWorkspace?: Readonly<Record<string, readonly BrowserPage[]>>
  readonly browserTabMetaByWorkspace?: Readonly<Record<string, PureClientDesktopBrowserTabMeta>>
  readonly browserAnnotationsByPageId?: Readonly<Record<string, readonly BrowserPageAnnotation[]>>
  readonly openFilesWithDrafts?: Readonly<Record<string, readonly PersistedOpenFile[]>>
  readonly tabSelectionByWorktree?: Readonly<Record<string, PureClientTabSelection>>
}

/**
 * `startedHere`: typed into a clean copy, by a window that never had the text main stores for the file.
 * `waiting`: no tab shows it; it waits to be reopened.
 */
export type PureClientDraft = PersistedOpenFile & {
  readonly startedHere?: true
  readonly waiting?: true
}

/** Incremental per-window delta sent from a renderer to main's desktop overlay store. */
export type PureClientDesktopOverlayPatch = {
  readonly browserPagesSet?: Readonly<Record<string, readonly BrowserPage[]>>
  readonly browserPagesRemove?: readonly string[]
  readonly browserTabMetaSet?: Readonly<Record<string, PureClientDesktopBrowserTabMeta>>
  readonly browserTabMetaRemove?: readonly string[]
  readonly browserAnnotationsSet?: Readonly<Record<string, PureClientBrowserAnnotations>>
  readonly browserAnnotationsRemove?: readonly string[]
  readonly draftsSet?: Readonly<Record<string, PureClientDraft>>
  readonly draftsRemove?: readonly string[]
  /** Of `draftsRemove`: saved or discarded here, so no other window's tab takes the text over. */
  readonly draftsEnded?: readonly string[]
  /** Texts this window reopened as files of their own, by the file they were typed in. */
  readonly draftsRecovered?: Readonly<Record<string, readonly string[]>>
  readonly tabSelectionSet?: Readonly<Record<string, PureClientTabSelection>>
  /** Workspaces this window no longer has at all: nobody closed their tabs, so main keeps what they held. */
  readonly workspacesGone?: readonly string[]
  /** Workspaces the user removed here: the only thing that deletes what they held. */
  readonly workspacesRemoved?: readonly string[]
}

/** Stable per-tab key for an editor draft inside a pure-client desktop overlay patch. */
export function pureClientDraftTabKey(worktreeId: string, filePath: string): string {
  return `${worktreeId}\0${filePath}`
}
