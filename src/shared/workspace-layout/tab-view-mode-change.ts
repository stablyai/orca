/** A client's Chat/terminal switch for a terminal tab, sent to the window that owns the layout. */
export type TabViewModeChange = {
  worktreeId: string
  /** The host's tab id: the window's terminal tab id. */
  tabId: string
  viewMode: 'terminal' | 'chat'
}
