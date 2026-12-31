export type DiscoveredGitRepoRoot = {
  rootPath: string
  /** Forward-slash path relative to the workspace root ('.' when the workspace root itself is a git repo). */
  relativePath: string
  displayName: string
  /** True when `.git` is a file (linked git worktree or submodule) rather than a `.git` directory. */
  isWorktreeOrSubmodule: boolean
  memberId?: string
}

export type MultiRepoFileChange = {
  path: string
  oldPath?: string
  unmerged?: boolean
  indexStatus: string
  worktreeStatus: string
  staged: boolean
  unstaged: boolean
  untracked: boolean
}

export type MultiRepoRepositoryStatus = {
  rootPath: string
  relativePath: string
  displayName: string
  memberId?: string
  statusToken?: string
  headOid?: string
  branch: string | null
  upstream: string | null
  ahead: number
  behind: number
  changes: MultiRepoFileChange[]
  error?: string
}

export type MultiRepoWorkspaceStatusSnapshot = {
  workspaceRoot: string
  repositories: MultiRepoRepositoryStatus[]
  totalChangedFiles: number
  scannedAt: number
  /** Git members whose checkout and source repository were both deleted, so nothing is left to check. */
  deletedMemberIds?: string[]
}
