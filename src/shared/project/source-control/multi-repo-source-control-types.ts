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
  /** A configured upstream may be gone, leaving no branch.ab counts. */
  upstreamCompared?: boolean
  ahead: number
  behind: number
  changes: MultiRepoFileChange[]
  /** Set past the caller's `statusLimit`: `changes` is cut there and `statusLength` counts them all. */
  didHitLimit?: true
  statusLength?: number
  /** Changes when a commit, checkout or `git add` moves HEAD or the index. */
  gitState?: string
  error?: string
}

/** Narrows a status read to what its caller needs again. */
export type MultiRepoStatusSelection = {
  /** Read only these repositories, without scanning the folder. With `unlessGitState`, one still in that state is left out. */
  onlyRepositories?: { rootPath: string; unlessGitState?: string }[]
  /** Discovered repositories the caller lists besides `onlyRepositories`; they count towards the discovery limit. */
  unnamedCount?: number
  skipRootPaths?: string[]
  /** Most changes returned per repository; every change without it. With it, `statusToken` covers the listed rows, not file contents. */
  statusLimit?: number
}

export type MultiRepoWorkspaceStatusSnapshot = {
  workspaceRoot: string
  repositories: MultiRepoRepositoryStatus[]
  totalChangedFiles: number
  scannedAt: number
  /** Repositories left out because they are still in their `unlessGitState`; another one asked for and left out is gone. */
  unchangedRootPaths?: string[]
  /** Git members whose checkout and source repository were both deleted, so nothing is left to check. */
  deletedMemberIds?: string[]
}
