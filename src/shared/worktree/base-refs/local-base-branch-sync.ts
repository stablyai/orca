import { readGitCommandFailureStderr } from '../../git/commands/git-command-failure-text'
import { retryOnGitLockContention } from '../../git/commands/git-lock-contention'
import type { LocalBaseBranchGit } from './local-base-branch-fast-forward'
import {
  checkBranchFreeAt,
  checkEligible,
  checkIdsAndRef,
  pickBackupBranch,
  readTip,
  refExists
} from './local-base-branch-sync-checks'

export type LocalBaseBranchSyncRequest = {
  localBranch: string
  /** The local tip the card counted; Sync refuses if the branch moved since. */
  localOid: string
  remoteOid: string
}

export type LocalBaseBranchUndoRequest = LocalBaseBranchSyncRequest & { backupBranch: string }

export type LocalBaseBranchSyncFailureReason =
  /** The branch moved since the card counted it. */
  | 'changed'
  /** A checkout, rebase or bisect owns the branch. */
  | 'checked_out'
  /** Orca could not tell whether a checkout owns the branch, so it did not write. */
  | 'unverifiable'
  /** The repo or refs no longer qualify (shallow, symbolic branch, nothing local-only, bad ids). */
  | 'not_eligible'
  /** The host is already running as many of these operations as it keeps track of. */
  | 'busy'
  | 'error'

export type LocalBaseBranchSyncFailure = {
  status: 'failed'
  reason: LocalBaseBranchSyncFailureReason
  /** Git's own stderr, shown raw behind the card's chevron. */
  gitOutput?: string
}

export type LocalBaseBranchSyncResult =
  | {
      status: 'synced'
      backupBranch: string
      /**
       * The probe after the write saw a checkout or reservation of the branch, or could not tell. Not proof
       * a checkout went stale (no files were touched); one that publishes HEAD after the probe still reads clean.
       */
      checkedOutAfter?: true
    }
  | LocalBaseBranchSyncFailure
  /** Git's answer was lost and the refs match neither before nor after; nothing is deleted. */
  | { status: 'uncertain'; backupBranch?: string }

export type LocalBaseBranchUndoResult =
  | {
      status: 'restored'
      backupBranch: string
      /** As on `synced`: the probe after the write saw the branch in use, or could not tell. */
      checkedOutAfter?: true
    }
  | LocalBaseBranchSyncFailure
  | { status: 'uncertain'; backupBranch: string }

const MAX_NAME_RACES = 3
// Why: update-ref runs the reference-transaction hook; this action must never run repo code.
const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null']

/** Saves the local tip on a new backup branch and moves the branch to the remote tip in one Git transaction. Ref-only; never rejects; never deletes. */
export async function syncLocalBaseBranchToRemote(
  git: LocalBaseBranchGit,
  repoPath: string,
  request: LocalBaseBranchSyncRequest
): Promise<LocalBaseBranchSyncResult> {
  const { localBranch, localOid, remoteOid } = request
  const fullRef = `refs/heads/${localBranch}`
  try {
    const blocked =
      (await checkEligible(git, repoPath, request)) ??
      (await checkBranchFreeAt(git, repoPath, fullRef, localOid))
    if (blocked) {
      return blocked
    }
  } catch (error) {
    return failure('error', error)
  }

  for (let race = 0; race < MAX_NAME_RACES; race += 1) {
    let backupBranch: string
    try {
      backupBranch = await pickBackupBranch(git, repoPath, localBranch)
    } catch (error) {
      return failure('error', error)
    }
    const backupRef = `refs/heads/${backupBranch}`
    try {
      // One transaction: the backup exists exactly when the branch moved. The CAS keeps a commit made since the check.
      const moved = await retryOnGitLockContention(() =>
        git.updateRefUnlessInUse(
          repoPath,
          fullRef,
          [
            ...NO_HOOKS,
            'update-ref',
            '--no-deref',
            '-m',
            `orca: sync ${localBranch} to remote, local commits on ${backupBranch}`,
            '--stdin'
          ],
          `create ${backupRef} ${localOid}\nupdate ${fullRef} ${remoteOid} ${localOid}\n`
        )
      )
      if (!moved) {
        return await refusedAsInUse(git, repoPath, fullRef)
      }
    } catch (error) {
      // Only Git's own exit settles the write; after a lost caller result the child may still commit.
      if (!isGitExit(error)) {
        return { status: 'uncertain', backupBranch }
      }
      const settled = await readOutcome(git, repoPath, request, backupRef)
      if (settled === 'committed') {
        return await synced(git, repoPath, fullRef, backupBranch)
      }
      if (settled === 'unknown') {
        return { status: 'uncertain', backupBranch }
      }
      if (settled === 'branch_moved') {
        return { status: 'failed', reason: 'changed' }
      }
      // Not committed: another writer took the name between the read and the write, so pick again.
      if (await refExists(git, repoPath, backupRef)) {
        continue
      }
      return failure('error', error)
    }
    return await synced(git, repoPath, fullRef, backupBranch)
  }
  return { status: 'failed', reason: 'error' }
}

/** Puts the branch back on the saved tip if nothing moved it since Sync. The backup branch is always kept. Never rejects. */
export async function undoLocalBaseBranchSync(
  git: LocalBaseBranchGit,
  repoPath: string,
  request: LocalBaseBranchUndoRequest
): Promise<LocalBaseBranchUndoResult> {
  const { localBranch, localOid, remoteOid, backupBranch } = request
  const fullRef = `refs/heads/${localBranch}`
  try {
    const blocked =
      (await checkIdsAndRef(git, repoPath, request)) ??
      (await checkBranchFreeAt(git, repoPath, fullRef, remoteOid))
    if (blocked) {
      return blocked
    }
  } catch (error) {
    return failure('error', error)
  }
  try {
    const moved = await retryOnGitLockContention(() =>
      git.updateRefUnlessInUse(repoPath, fullRef, [
        ...NO_HOOKS,
        'update-ref',
        '--no-deref',
        '-m',
        `orca: undo sync of ${localBranch}, local commits stay on ${backupBranch}`,
        fullRef,
        localOid,
        remoteOid
      ])
    )
    if (!moved) {
      return await refusedAsInUse(git, repoPath, fullRef)
    }
  } catch (error) {
    if (!isGitExit(error)) {
      return { status: 'uncertain', backupBranch }
    }
    const tip = await readTip(git, repoPath, fullRef)
    if (tip === localOid) {
      return await restored(git, repoPath, fullRef, backupBranch)
    }
    if (tip === remoteOid) {
      return failure('error', error)
    }
    return tip === undefined
      ? { status: 'uncertain', backupBranch }
      : { status: 'failed', reason: 'changed' }
  }
  return await restored(git, repoPath, fullRef, backupBranch)
}

/** For an outcome left uncertain: once Git has had time to finish, a committed write reads as synced; anything else stays uncertain. */
export async function reconcileUncertainSync(
  git: LocalBaseBranchGit,
  repoPath: string,
  request: LocalBaseBranchSyncRequest,
  backupBranch: string
): Promise<LocalBaseBranchSyncResult> {
  const fullRef = `refs/heads/${request.localBranch}`
  return (await readOutcome(git, repoPath, request, `refs/heads/${backupBranch}`)) === 'committed'
    ? await synced(git, repoPath, fullRef, backupBranch)
    : { status: 'uncertain', backupBranch }
}

/** A numeric exit code means the Git process ran to its end; a transport or abandoned-worker error does not. */
function isGitExit(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'number' &&
    error.code > 0
  )
}

async function synced(
  git: LocalBaseBranchGit,
  repoPath: string,
  fullRef: string,
  backupBranch: string
): Promise<LocalBaseBranchSyncResult> {
  return (await mayBeCheckedOutAfter(git, repoPath, fullRef))
    ? { status: 'synced', backupBranch, checkedOutAfter: true }
    : { status: 'synced', backupBranch }
}

async function restored(
  git: LocalBaseBranchGit,
  repoPath: string,
  fullRef: string,
  backupBranch: string
): Promise<LocalBaseBranchUndoResult> {
  return (await mayBeCheckedOutAfter(git, repoPath, fullRef))
    ? { status: 'restored', backupBranch, checkedOutAfter: true }
    : { status: 'restored', backupBranch }
}

/** Git has no lock against a concurrent checkout: true when one may own the branch after the write, including when the probe failed or ran out of time. */
async function mayBeCheckedOutAfter(
  git: LocalBaseBranchGit,
  repoPath: string,
  fullRef: string
): Promise<boolean> {
  try {
    const use = await git.readBranchUseAfterWrite(repoPath, fullRef)
    return use === undefined || use.reserved || use.ownerPath !== undefined
  } catch {
    return true
  }
}

/** Why a write was refused at the post-admission recheck: a known owner, or an answer Orca could not get. */
async function refusedAsInUse(
  git: LocalBaseBranchGit,
  repoPath: string,
  fullRef: string
): Promise<LocalBaseBranchSyncFailure> {
  const use = await git.readBranchUse(repoPath, fullRef, true).catch(() => undefined)
  return use?.ownerPath || use?.reserved
    ? { status: 'failed', reason: 'checked_out' }
    : { status: 'failed', reason: 'unverifiable' }
}

/** Which side of the transaction the refs are on after Git's answer was lost. */
async function readOutcome(
  git: LocalBaseBranchGit,
  repoPath: string,
  { localBranch, localOid, remoteOid }: LocalBaseBranchSyncRequest,
  backupRef: string
): Promise<'committed' | 'not_committed' | 'branch_moved' | 'unknown'> {
  const tip = await readTip(git, repoPath, `refs/heads/${localBranch}`)
  const backup = await readTip(git, repoPath, backupRef)
  if (tip === remoteOid && backup === localOid) {
    return 'committed'
  }
  if (tip === localOid) {
    return 'not_committed'
  }
  return tip === undefined ? 'unknown' : 'branch_moved'
}

function failure(
  reason: LocalBaseBranchSyncFailureReason,
  error: unknown
): LocalBaseBranchSyncFailure {
  const stderr = readGitCommandFailureStderr(error)?.trim()
  const gitOutput = stderr || (error instanceof Error ? error.message : undefined)
  return gitOutput
    ? { status: 'failed', reason, gitOutput: gitOutput.slice(0, 2000) }
    : { status: 'failed', reason }
}
