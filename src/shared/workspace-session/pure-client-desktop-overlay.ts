import type { BrowserPage } from '../browser/workspaces/browser-workspace-types'
import type { PersistedOpenFile } from './workspace-session-state-types'

export type PureClientDesktopBrowserTabMeta = {
  readonly sessionProfileId?: string | null
  readonly sessionPartition?: string | null
}

/** Desktop-only state for a pure-client paired server that never lives on the server:
 *  local webview pages (browserRuntimeEnvironmentId === null) and unsaved editor drafts. */
export type PureClientDesktopOverlay = {
  readonly browserPagesByWorkspace?: Readonly<Record<string, readonly BrowserPage[]>>
  readonly browserTabMetaByWorkspace?: Readonly<Record<string, PureClientDesktopBrowserTabMeta>>
  readonly openFilesWithDrafts?: Readonly<Record<string, readonly PersistedOpenFile[]>>
}

/** Incremental per-window delta sent from a renderer to main's desktop overlay store. */
export type PureClientDesktopOverlayPatch = {
  readonly browserPagesSet?: Readonly<Record<string, readonly BrowserPage[]>>
  readonly browserPagesRemove?: readonly string[]
  /** Per workspace in browserPagesSet: stand-in page ids whose saved page (if any) main keeps. */
  readonly browserPagesKeepSaved?: Readonly<Record<string, readonly string[]>>
  readonly browserTabMetaSet?: Readonly<Record<string, PureClientDesktopBrowserTabMeta>>
  readonly browserTabMetaRemove?: readonly string[]
  readonly draftsSet?: Readonly<Record<string, PersistedOpenFile>>
  readonly draftsRemove?: readonly string[]
}

/** Stable per-tab key for an editor draft inside a pure-client desktop overlay patch. */
export function pureClientDraftTabKey(worktreeId: string, filePath: string): string {
  return `${worktreeId}\0${filePath}`
}
