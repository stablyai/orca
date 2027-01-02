import type { GitBranchChangeStatus } from '../status/git-status-types'
import type { LargeDiffRenderLimit } from '../../source-control/diff/large-diff-render-limit'

// Mobile consumes git-status-types.ts directly to avoid this desktop aggregate.

export type GitBranchChangeEntry = {
  path: string
  status: GitBranchChangeStatus
  oldPath?: string
  added?: number
  removed?: number
}

export type GitBranchCompareSummary = {
  baseRef: string
  /** Qualified ref the host measured; older hosts omit it. */
  resolvedBaseRef?: string
  baseOid: string | null
  compareRef: string
  headOid: string | null
  mergeBase: string | null
  changedFiles: number
  commitsAhead?: number
  commitsBehind?: number
  status: 'ready' | 'invalid-base' | 'unborn-head' | 'no-merge-base' | 'loading' | 'error'
  errorMessage?: string
}

export type GitBranchCompareResult = {
  summary: GitBranchCompareSummary
  entries: GitBranchChangeEntry[]
}

export type GitCommitCompareSummary = {
  commitOid: string
  parentOid: string | null
  compareRef: string
  baseRef: string
  changedFiles: number
  status: 'ready' | 'invalid-commit' | 'error'
  errorMessage?: string
}

export type GitCommitCompareResult = {
  summary: GitCommitCompareSummary
  entries: GitBranchChangeEntry[]
}

export type GitDiffTextResult = {
  kind: 'text'
  originalContent: string
  modifiedContent: string
  originalIsBinary: false
  modifiedIsBinary: false
  /** The writer's UTF-8 baseline for a modified side displayed in another encoding. */
  modifiedUtf8DiskSignature?: string
  /** The editor decodes the modified file too, so its baseline is `modifiedContent`, not the bytes. */
  modifiedHasUtf16Bom?: true
  modifiedFromCommit?: true
  /** True when the modified side is a working-tree symlink (content is its link target, not an editable file). */
  modifiedIsSymlink?: true
  largeDiffRenderLimit?: LargeDiffRenderLimit
}

export type GitDiffBinaryResult = {
  kind: 'binary'
  originalContent: string
  modifiedContent: string
  /** Legacy flag used by the renderer for any binary format it can preview, including PDFs. */
  isImage?: boolean
  /** MIME type for binary preview rendering, e.g. "image/png" or "application/pdf" */
  mimeType?: string
  /** True only for a proven deletion — distinct from an empty modified side caused by a read failure or size cap. */
  modifiedDeleted?: boolean
  /** A side passed the 10 MiB read cap: too large to diff, not necessarily binary. Older clients show it as binary. */
  tooLarge?: boolean
  /** Set by a remote client, never the host: the host refused the diff as too large to send over the connection. */
  tooLargeForConnection?: boolean
  /** The text diff of a symlink sent to a remote client, which unwraps it. Older clients show it as binary. */
  symlinkDiff?: GitDiffTextResult
} & (
  | { originalIsBinary: true; modifiedIsBinary: boolean }
  | { originalIsBinary: boolean; modifiedIsBinary: true }
)

export type GitDiffResult = GitDiffTextResult | GitDiffBinaryResult

/** One file of a commit, read against its first parent (or the empty tree). */
export type GitCommitDiffArgs = {
  commitOid: string
  parentOid?: string | null
  filePath: string
  oldPath?: string
  /** A nested repo inside the worktree that owns the commit; file paths are relative to it. */
  repoSubpath?: string
}
