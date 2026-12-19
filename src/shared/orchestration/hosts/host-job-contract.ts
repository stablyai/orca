/** A command run in a terminal on a placed host: builds, tests and checks that need no agent.
 *  uncertain: its start was sent but never confirmed, so it may or may not have run; it is never
 *  started again on its own. */
export type HostJobState = 'starting' | 'running' | 'exited' | 'failed' | 'lost' | 'uncertain'

export type HostJob = {
  jobId: string
  /** The host's environment ID, `local` for this coordinator. */
  environmentId: string
  hostName: string
  worktree: string
  command: string
  terminal: string | null
  state: HostJobState
  exitCode: number | null
  error: string | null
  createdAt: string
  endedAt: string | null
  /** While starting on a pool pod that clones the job's repo into its worktree first. */
  seeding?: { hostRepo: string; path: string; since: string } | null
}

export type HostJobShow = {
  job: HostJob
  /** The terminal's last lines, when the host answered. */
  output: string[] | null
}
