export type GitBlameCommit = {
  oid: string
  author: string
  authorEmail: string
  /** Unix epoch milliseconds. */
  authorTime: number
  summary: string
}

/**
 * Blame of a file as committed at `headOid`. `ranges` is flat triples of
 * `[startLine (1-based), lineCount, commitIndex]`, sorted by start line.
 */
export type GitBlameResult =
  | {
      kind: 'ready'
      /** Opaque committed-baseline and blame-input identity; echoed back as `knownHeadOid`. */
      headOid: string
      commits: GitBlameCommit[]
      ranges: number[]
      /** The HEAD blob, the baseline unsaved and uncommitted edits are mapped against. */
      headText: string
      /**
       * The owning repo's root relative to the blamed worktree path, '/'-separated; '' at the root.
       * Null when that root is outside the worktree or unresolved; commits then open at the root.
       */
      repoSubpath?: string | null
    }
  /**
   * `unchanged`: the baseline and blame inputs still match `knownHeadOid`, so the blame isn't resent;
   * repo ownership is, since a retargeted link or a failed lookup can change it without moving HEAD.
   */
  | { kind: 'unchanged'; repoSubpath?: string | null }
  | { kind: 'untracked' | 'too-large' | 'unavailable' }
