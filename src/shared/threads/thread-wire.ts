/** A thread whose tab is gone and that can be reopened. */
export type ClosedThread = {
  /** Opaque; a client only passes it back. */
  id: string
  state: 'closed' | 'done'
  worktreeId: string
  workspaceName: string
  projectName?: string
  agent: string
  /** A chat reopens by this id. */
  chatSessionId?: string
  /** A terminal agent resumes this session from history. */
  providerSessionId?: string
  title: string
  at: number
  pullRequest?: { number: number; state: string }
  doneAt?: number
}

export type ThreadsListResult =
  | { revision: string; unchanged: true }
  | { revision: string; threads: ClosedThread[] }
