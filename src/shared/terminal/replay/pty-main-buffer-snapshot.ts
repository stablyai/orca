import type { TerminalColorState } from '../protocol/queries/terminal-view-attributes'

/** Result of pty:getMainBufferSnapshot. */
export type PtyMainBufferSnapshot = {
  data: string
  frameRestoreAnsi?: string
  cols: number
  rows: number
  cwd?: string | null
  lastTitle?: string
  seq?: number
  /** Bounds post-restore duplicates; equals seq when the pending delivery queue is empty. */
  pendingDeliveryStartSeq?: number
  source?: 'headless' | 'renderer'
  /** The pane's own screen, sent because the host's copy did not arrive in time; it repairs nothing. */
  hostCopyLate?: true
  alternateScreen?: boolean
  /** Authoritative normal buffer paired with an alternate-screen frame. */
  scrollbackAnsi?: string
  /** Write the incomplete escape after post-replay resets, just before live chunks. */
  pendingEscapeTailAnsi?: string
  /** Effective flags at seq; absent means unknown, never zero. */
  kittyKeyboardFlags?: number
  terminalOwner?: 'shell'
  /** OSC color sets and resets the image cannot hold; apply after the post-replay reset. */
  colorState?: TerminalColorState
}
