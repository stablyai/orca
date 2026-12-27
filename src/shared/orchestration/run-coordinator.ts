import type { PtyLivenessVerdict } from '../terminal/pty/lifecycle/pty-liveness-verdict'

/** Where a Run's coordinator is and whether it is still there, as this host sees it at request time. */
export type RunCoordinator = {
  /** Its terminal or chat, not its agent: a live terminal may sit at a shell prompt. */
  liveness: PtyLivenessVerdict['status']
  /** Absent when this host does not know the coordinator's workspace. A group folder workspace (folder:<id>) has no `repoId`. */
  repoId?: string
  worktreePath?: string
}
