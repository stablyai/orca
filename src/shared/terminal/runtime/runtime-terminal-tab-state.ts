/** Whether a listed terminal is in a tab. */
export type RuntimeTerminalTabState = {
  /** Live, but in no tab. */
  orphaned?: boolean
  /** Orphaned on purpose: created without a tab, and nobody has opened it in one. Absent on older hosts. */
  tabless?: true
  /** Orphaned PTY’s last recorded pane may survive in its owning renderer despite graph omission; absent if unknown/old host. */
  recordedPaneKey?: string
}
