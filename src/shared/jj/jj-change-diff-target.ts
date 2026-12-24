import type { GitBranchChangeEntry } from '../git/diff/git-diff-compare-types'
import type { JjSnapshotChange, JjWorkspaceSnapshot } from './jj-workspace-snapshot'

/** Why a changed file cannot be shown as a diff of two Git commits. */
export type JjChangeDiffBlocker =
  /** No single commit holds the "before" side of a change with several parents. */
  | 'merge-working-copy'
  /** Git stores only one side of a conflicted file, so its blob is not the file's contents. */
  | 'conflict'
  /** A symlink, submodule or other entry whose blob is not file text. */
  | 'not-regular-file'
  /** The runtime commit-diff route rewrites backslashes and rejects drive-shaped paths. */
  | 'unsupported-path'

/**
 * A jj change is a Git commit in a colocated repo, so one file of it is the same thing as one file
 * of a Git commit: two blobs named by commit id and path.
 */
export type JjChangeDiffTarget = {
  entry: GitBranchChangeEntry
  commitOid: string
  /** Null when the parent is jj's root commit, which has no Git object. */
  parentOid: string | null
}

const STATUS: Record<JjSnapshotChange['status'], GitBranchChangeEntry['status']> = {
  modified: 'modified',
  added: 'added',
  removed: 'deleted',
  renamed: 'renamed',
  copied: 'copied'
}

function isRegularOrAbsent(type: JjSnapshotChange['sourceType']): boolean {
  return type === 'file' || type === 'absent'
}

export function jjChangeDiffBlocker(
  snapshot: JjWorkspaceSnapshot,
  change: JjSnapshotChange
): JjChangeDiffBlocker | null {
  if (snapshot.parents.length !== 1) {
    return 'merge-working-copy'
  }
  // A conflicted jj commit's Git tree is an encoding, not the files: it holds one side of each
  // conflicted file and replaces anything at jj's reserved names (`.jjconflict-*`,
  // `JJ-CONFLICT-README`). Until those are read from jj itself, no file of a comparison with a
  // conflicted end is shown, including a parent's conflict the working copy has resolved.
  if (
    snapshot.workingCopy.hasConflict ||
    snapshot.parents[0].hasConflict ||
    change.sourceType === 'conflict' ||
    change.targetType === 'conflict'
  ) {
    return 'conflict'
  }
  const paths = [change.path, ...(change.sourcePath ? [change.sourcePath] : [])]
  if (!isRegularOrAbsent(change.sourceType) || !isRegularOrAbsent(change.targetType)) {
    return 'not-regular-file'
  }
  return paths.some((path) => path.includes('\\') || /^[a-zA-Z]:\//.test(path))
    ? 'unsupported-path'
    : null
}

export function jjChangeDiffTarget(
  snapshot: JjWorkspaceSnapshot,
  change: JjSnapshotChange
): JjChangeDiffTarget | null {
  if (jjChangeDiffBlocker(snapshot, change) !== null) {
    return null
  }
  const parentId = snapshot.parents[0].commitId
  return {
    entry: {
      path: change.path,
      status: STATUS[change.status],
      ...(change.sourcePath ? { oldPath: change.sourcePath } : {})
    },
    commitOid: snapshot.workingCopy.commitId,
    parentOid: /^0+$/.test(parentId) ? null : parentId
  }
}
