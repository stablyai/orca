/** Where the Orca GUI opens a local worker's live terminal or chat; the same target shape a crew row opens. */
export type WorkerGuiTarget =
  | { kind: 'terminal'; handle: string }
  | { kind: 'chat'; sessionId: string; worktreeId: string }

/** What the Orca GUI currently shows for a worker: the label of its tab or chat, and the target it opens. */
export type WorkerGui = {
  /** The tab/chat label the GUI shows now; null when this Orca has no live GUI name for it. */
  label: string | null
  /** A stable identifier of the terminal or chat the GUI opens for it; null when this Orca cannot open it. */
  target: WorkerGuiTarget | null
}
