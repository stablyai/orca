/** A host that runs per-pane prompt queues for its own terminals advertises this. */
export const TERMINAL_PROMPT_QUEUE_CAPABILITY = 'terminal.prompt-queue.v1' as const

export const TERMINAL_PROMPT_QUEUE_SUBSCRIBE_METHOD = 'terminal.subscribePromptQueues'
export const TERMINAL_PROMPT_QUEUE_UPDATE_METHOD = 'terminal.updatePromptQueue'

/** Queued text is sent verbatim, so the cap only bounds one paste. */
export const TERMINAL_PROMPT_QUEUE_MAX_TEXT_LENGTH = 100_000
export const TERMINAL_PROMPT_QUEUE_MAX_ITEMS = 50

export type TerminalPromptQueueAgent = 'claude' | 'codex'

/**
 * - `pending`: waits its turn; the only state a person may edit, delete or move.
 * - `sending`: the host is pasting and submitting it.
 * - `running`: submitted; the host waits for its turn (or command) to finish.
 * - `uncertain`: the host cannot tell whether the agent took it, so nothing after it is sent.
 * - `orphaned`: the agent session it was queued for has ended; it can only be copied or deleted.
 */
export type TerminalPromptQueueItemState =
  | 'pending'
  | 'sending'
  | 'running'
  | 'uncertain'
  | 'orphaned'

/** Why an `uncertain` item could not be confirmed. */
export type TerminalPromptQueueUncertainCause =
  /** The paste is in the composer but Enter was held back (a dialog or typing appeared). */
  | 'submit-withheld'
  /** The write failed part-way or its outcome is unknown. */
  | 'write-unknown'
  /** The text was still in the composer after Enter and the screen settled. */
  | 'still-in-composer'
  /** Nothing changed on screen after Enter. */
  | 'no-response'
  /** The terminal went away while the item was in flight. */
  | 'disconnected'

export type TerminalPromptQueueItem = {
  id: string
  text: string
  state: TerminalPromptQueueItemState
  enqueuedAt: number
  uncertainCause?: TerminalPromptQueueUncertainCause
}

/** Each reason waits for an explicit resume; none resumes on its own. */
export type TerminalPromptQueuePauseReason =
  /** The person paused it. */
  | 'user'
  /** The person stopped the agent's turn. */
  | 'stopped'
  /** An item's delivery could not be confirmed. */
  | 'uncertain'
  /** The agent session the items were queued for ended or was replaced. */
  | 'binding-lost'
  /** A slash command opened a menu or asked something that the person must finish in the terminal. */
  | 'command-needs-input'
  /** The terminal disconnected. */
  | 'disconnected'

/** Recomputed on every check, never stored: why the next item is not being sent right now. */
export type TerminalPromptQueueWaitReason =
  | 'agent-busy'
  | 'approval'
  | 'draft'
  | 'editing'
  | 'not-ready'
  | 'agent-unrecognized'

export type TerminalPromptQueueSnapshot = {
  paneKey: string
  /**
   * Bumped when items, order, edits or pause change, and a pane's next queue starts above its last;
   * frames carrying a lower one are stale.
   */
  revision: number
  agent: TerminalPromptQueueAgent | null
  items: TerminalPromptQueueItem[]
  paused: TerminalPromptQueuePauseReason | null
  waiting: TerminalPromptQueueWaitReason | null
  editingItemId: string | null
}

export type TerminalPromptQueueOp =
  | { kind: 'enqueue'; text: string }
  | { kind: 'remove'; itemId: string }
  | { kind: 'move-to-front'; itemId: string }
  /** `subscriberId`: the client that holds the edit, taken only while it subscribes; only the holder saves or cancels. */
  | { kind: 'begin-edit'; itemId: string; subscriberId: string }
  | { kind: 'save-edit'; itemId: string; text: string; subscriberId: string }
  | { kind: 'cancel-edit'; itemId: string; subscriberId: string }
  | { kind: 'pause' }
  | { kind: 'resume' }
  /** `sent`: drop it as delivered; `not-sent`: put it back at the head as pending. */
  | { kind: 'resolve-uncertain'; itemId: string; outcome: 'sent' | 'not-sent' }

export type TerminalPromptQueueOpRefusal =
  | 'no-terminal'
  | 'no-agent'
  | 'unsupported-agent'
  | 'not-found'
  | 'locked'
  | 'empty-text'
  | 'too-long'
  | 'full'

export type TerminalPromptQueueUpdateResult =
  | { ok: true; snapshot: TerminalPromptQueueSnapshot }
  | {
      ok: false
      refused: TerminalPromptQueueOpRefusal
      snapshot: TerminalPromptQueueSnapshot | null
    }

/** One frame of the queue subscription: every changed queue, and the panes whose queue is gone. */
export type TerminalPromptQueueEvent = {
  queues: TerminalPromptQueueSnapshot[]
  removedPaneKeys: string[]
  /** True on the first frame: the full set, replacing whatever the client held. */
  reset?: true
}

/** Shape check for a subscription frame read off the wire. */
export function isTerminalPromptQueueEvent(value: unknown): value is TerminalPromptQueueEvent {
  if (typeof value !== 'object' || value === null) {
    return false
  }
  const frame: { queues?: unknown; removedPaneKeys?: unknown } = value
  return Array.isArray(frame.queues) && Array.isArray(frame.removedPaneKeys)
}

export function isTerminalPromptQueueAgent(value: unknown): value is TerminalPromptQueueAgent {
  return value === 'claude' || value === 'codex'
}
