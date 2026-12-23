import type { BotChatTreeWorker } from './bot-chat-tree'

/** One of the bot's Dispatches, with the root chat its creator chain leads to (null: none). */
export type BotChatTreeDispatch = {
  id: string
  chatId: string | null
  settled: boolean
  failed: boolean
  /** Settled: when; else when it started. */
  at: number
  /** When it started, settled or not. */
  startedAt?: number
  /** Settled with no completion time on record (an early failure writer left it out): `at` is then
   *  when it was created, which orders it but dates nothing. */
  undated?: true
  worktreeId: string | null
  /** Its Task's title, for search; absent when the host read none. */
  title?: string
  /** The paired server that runs it as its own; this host keeps no worker record for it. */
  serverEnvironmentId?: string
  /** The paired host running a federated dispatch whose worker record lives here. */
  hostEnvironmentId?: string
  /** The agent that server named for it. */
  agent?: string
  /** The chat session its worker runs in, when one does. */
  workerSessionId?: string
  /** The pane its worker runs in: all that names a terminal worker. */
  workerPaneKey?: string
  reassigned?: true
  /** Settled, and its worker's chat is busy again: since when, in what state. */
  followUp?: { state: 'running' | 'needs-you'; since: number }
}

/** A settled Dispatch's row as it runs again, without what its outcome put on it. */
export function followUpRow(
  row: BotChatTreeWorker,
  { state, since }: NonNullable<BotChatTreeDispatch['followUp']>
): BotChatTreeWorker {
  const running: BotChatTreeWorker = { ...row, state, startedAt: since, followUp: true }
  delete running.settledAt
  delete running.settledUndated
  delete running.waitsOnBackground
  delete running.idle
  delete running.neverStarted
  return running
}
