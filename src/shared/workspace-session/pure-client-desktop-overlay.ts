import type { BrowserPage } from '../browser/workspaces/browser-workspace-types'
import type { PersistedOpenFile } from './workspace-session-state-types'

/** Desktop-only state for a pure-client paired server that never lives on the server:
 *  local webview pages (browserRuntimeEnvironmentId === null) and unsaved editor drafts. */
export type PureClientDesktopOverlay = {
  readonly browserPagesByWorkspace?: Readonly<Record<string, readonly BrowserPage[]>>
  readonly openFilesWithDrafts?: Readonly<Record<string, readonly PersistedOpenFile[]>>
}
