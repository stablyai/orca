/** A thread that is open in a tab, as its `worktree.ps` agent row carries it. */
export type ThreadState = {
  /** Opaque; a client only passes it back. */
  id: string
  state: 'open' | 'done' | 'snoozed' | 'woke'
  /** It or an agent it started is working or waiting on the person, so it cannot be marked done. */
  running?: true
  /** Time left when the reply was built. A row sent again unchanged keeps its earlier count. */
  snoozedForMs?: number
  /** On the host's clock: tells one snooze from another. Count down with `snoozedForMs`. */
  snoozedUntil?: number
  doneAt?: number
  /** When it last came back, by waking or because the person took Done back. Gone after a newer turn. */
  returnedAt?: number
  /** Its last activity and name before its tab closed, once reopened and until something is said: the row only
   *  knows the reopening. The name alone comes with a row that has no words of its own. */
  at?: number
  title?: string
}

/** A thread whose tab is gone and that can be reopened. */
export type ClosedThread = Pick<
  ThreadState,
  'id' | 'snoozedForMs' | 'snoozedUntil' | 'doneAt' | 'returnedAt'
> & {
  state: 'closed' | 'done' | 'snoozed' | 'woke'
  worktreeId: string
  workspaceName: string
  projectName?: string
  agent: string
  /** A chat reopens by this id. */
  chatSessionId?: string
  /** A terminal agent resumes this session from history. */
  providerSessionId?: string
  /** A terminal agent whose tab is still there, not started since the server was: open that tab instead. */
  tabId?: string
  title: string
  at: number
  pullRequest?: { number: number; state: string }
}

export type ThreadsListResult =
  | { revision: string; unchanged: true }
  | { revision: string; threads: ClosedThread[] }

/** `change` is what a later undo takes back. `closed`: the tab closed too, so Undo also reopens the thread. */
export type ThreadsChangeResult = { change: string; closed?: true }

/** The messages `threads.change` refuses with. */
export type ThreadChangeRefusal =
  | 'thread_running'
  | 'thread_changed'
  | 'thread_missing'
  | 'thread_close_failed'
