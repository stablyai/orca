// Editing one file of a commit in the current stack, then replaying the commits after it.

export type StackCommitEditBlockReason =
  | 'not-in-stack'
  | 'merge-in-range'
  | 'operation-in-progress'
  | 'unsupported-file'

export type StackCommitEditability =
  | { editable: true; pushed: boolean }
  | { editable: false; reason: StackCommitEditBlockReason }

export type StackCommitEditTarget = {
  commitOid: string
  filePath: string
  /** The stack's merge base; commits reachable from it are not in the stack. */
  baseOid?: string | null
}

export type StackCommitFileRewriteRequest = StackCommitEditTarget & { content: string }

export type StackCommitFileRewriteResult =
  | { status: 'unchanged' }
  | {
      /** conflicted: the replay stopped mid-rebase on a later commit's conflict. */
      status: 'rewritten' | 'conflicted'
      commitOid: string
      parentOid: string | null
      /** Old → new oid for the edited commit and every replayed commit, when the replay settled. */
      rewrittenCommits: Record<string, string>
      autostashConflict: boolean
    }
