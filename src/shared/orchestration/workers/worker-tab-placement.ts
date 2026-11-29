/** Display identities only. A structured worker's private pane credential never leaves its host. */
export type WorkerTabSurface = { sessionId: string } | { terminalLeafId: string }
export type WorkerTabPlacement = { creator: WorkerTabSurface; siblings: WorkerTabSurface[] }
export type WorkerChatPlacement = {
  worktreeId: string
  sessionId: string
  placement: WorkerTabPlacement
}
