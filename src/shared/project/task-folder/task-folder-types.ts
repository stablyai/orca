export type TaskFolderMemberKind = 'git' | 'folder'

export type TaskFolderMemberInput = {
  memberId: string
  displayName: string
  kind: TaskFolderMemberKind
  /** Absolute source repo or folder path on the executing host. */
  sourcePath: string
  repoId?: string
  baseRef?: string
  /** Optional explicit relative mount path inside the TaskFolder root. */
  relativePath?: string
}

export type PlannedTaskFolderMember = {
  memberId: string
  displayName: string
  kind: TaskFolderMemberKind
  sourcePath: string
  checkoutPath: string
  relativePath: string
  repoId?: string
  baseRef?: string
}

export type TaskFolderLayoutPlan = {
  taskRootPath: string
  /** Common ancestor mirrored when repos share a parent tree, or null for flat mounting. */
  anchorPath: string | null
  members: PlannedTaskFolderMember[]
  /** Any member paths outside taskRootPath that agent sandboxes need granted access to. */
  extraRoots: string[]
}

export type TaskFolderMemberCheckout = {
  memberId: string
  displayName: string
  kind: TaskFolderMemberKind
  sourcePath: string
  checkoutPath: string
  relativePath: string
  repoId?: string
  branch?: string
  /** Ref `branch` was created from; absent on workspaces made before it was recorded. */
  baseRef?: string
  /** Canonical Git administrative directory (`git rev-parse --git-dir`) captured when created; verified before teardown. */
  gitdirPath?: string
  /** Device+inode stamp (`dev:ino`) of the checkout's `.git` marker file captured at creation; only the inode is compared because st_dev changes across reboots/remounts. */
  gitMarkerInode?: string
  /** Proves `gitMarkerInode` was captured at worktree creation rather than inferred during teardown. */
  gitMarkerIdentityOrigin?: 'creation'
  /** True only when Orca created `branch` for this companion checkout; undefined/false preserves pre-existing branches on teardown. */
  branchCreatedByOrca?: boolean
  attachedDynamically?: boolean
}

export type TaskFolderRecord = {
  id: string
  projectId: string
  taskRootPath: string
  branchName: string
  members: TaskFolderMemberCheckout[]
  extraRoots: string[]
  /** Slash-separated relative paths linked from a plain-folder anchor into taskRootPath. */
  linkedRootEntries?: string[]
  createdAt: number
  updatedAt: number
}
