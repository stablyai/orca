import { readGitCommandFailureStderr } from '../../git/commands/git-command-failure-text'
import { retryOnGitLockContention } from '../../git/commands/git-lock-contention'
import {
  isRefProvenAbsent,
  revParseCommit,
  type LocalBaseBranchGit
} from './local-base-branch-fast-forward'

export type LocalBaseBranchSyncRequest = {
  localBranch: string
  /** The local tip the card counted; Sync refuses if the branch moved since. */
  localOid: string
  remoteOid: string
}

export type LocalBaseBranchUndoRequest = LocalBaseBranchSyncRequest & { backupBranch: string }

export type LocalBaseBranchSyncFailure = {
  ok: false
  reason: 'changed' | 'checked_out' | 'error'
  message?: string
}

export type LocalBaseBranchSyncResult =
  | { ok: true; backupBranch: string }
  | LocalBaseBranchSyncFailure

export type LocalBaseBranchUndoResult =
  | { ok: true; backupKept: boolean }
  | LocalBaseBranchSyncFailure

const MAX_BACKUP_SUFFIX = 100
// Why: update-ref runs the reference-transaction hook; this action must never run repo code.
const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null']

export function backupBranchCandidate(localBranch: string, attempt: number): string {
  return attempt <= 1 ? `${localBranch}-backup` : `${localBranch}-backup-${attempt}`
}

/** Whether `backupBranch` is one of the names Sync would have picked for `localBranch`. */
export function isBackupBranchFor(localBranch: string, backupBranch: string): boolean {
  const base = `${localBranch}-backup`
  if (!backupBranch.startsWith(base)) {
    return false
  }
  const suffix = backupBranch.slice(base.length)
  return suffix === '' || /^-[1-9][0-9]*$/.test(suffix)
}

/** Save the local-only commits on a new backup branch, then move the branch to the remote tip. Ref-only; never rejects. */
export async function syncLocalBaseBranchToRemote(
  git: LocalBaseBranchGit,
  repoPath: string,
  request: LocalBaseBranchSyncRequest
): Promise<LocalBaseBranchSyncResult> {
  const { localBranch, localOid, remoteOid } = request
  const fullRef = `refs/heads/${localBranch}`
  try {
    await git.exec(['check-ref-format', fullRef], repoPath)
    const blocked = await checkBranchStillAt(git, repoPath, fullRef, localOid)
    if (blocked) {
      return blocked
    }
    if ((await revParseCommit(git, repoPath, remoteOid)) !== remoteOid) {
      return { ok: false, reason: 'changed' }
    }
  } catch (error) {
    return failure(error)
  }

  let backupBranch: string
  try {
    backupBranch = await createBackupBranch(git, repoPath, localBranch, localOid)
  } catch (error) {
    return failure(error)
  }

  const removeBackup = () => deleteRefIfAt(git, repoPath, `refs/heads/${backupBranch}`, localOid)
  try {
    // The CAS keeps a commit made since the check; the in-use recheck runs right before Git starts.
    const moved = await retryOnGitLockContention(() =>
      git.updateRefUnlessInUse(repoPath, fullRef, [
        ...NO_HOOKS,
        'update-ref',
        '-m',
        `orca: sync to remote, local commits saved to ${backupBranch}`,
        fullRef,
        remoteOid,
        localOid
      ])
    )
    if (!moved) {
      await removeBackup()
      return { ok: false, reason: 'checked_out' }
    }
  } catch (error) {
    await removeBackup()
    const tip = await readBranchTip(git, repoPath, fullRef)
    return tip !== localOid ? { ok: false, reason: 'changed' } : failure(error)
  }
  return { ok: true, backupBranch }
}

/** Put the branch back on the saved tip if nothing moved it since Sync, then drop the backup if it is untouched. Never rejects. */
export async function undoLocalBaseBranchSync(
  git: LocalBaseBranchGit,
  repoPath: string,
  request: LocalBaseBranchUndoRequest
): Promise<LocalBaseBranchUndoResult> {
  const { localBranch, localOid, remoteOid, backupBranch } = request
  if (!isBackupBranchFor(localBranch, backupBranch)) {
    return { ok: false, reason: 'error', message: `${backupBranch} is not a sync backup` }
  }
  const fullRef = `refs/heads/${localBranch}`
  try {
    const blocked = await checkBranchStillAt(git, repoPath, fullRef, remoteOid)
    if (blocked) {
      return blocked
    }
    const moved = await retryOnGitLockContention(() =>
      git.updateRefUnlessInUse(repoPath, fullRef, [
        ...NO_HOOKS,
        'update-ref',
        '-m',
        `orca: undo sync, restored from ${backupBranch}`,
        fullRef,
        localOid,
        remoteOid
      ])
    )
    if (!moved) {
      return { ok: false, reason: 'checked_out' }
    }
  } catch (error) {
    const tip = await readBranchTip(git, repoPath, fullRef)
    return tip !== remoteOid ? { ok: false, reason: 'changed' } : failure(error)
  }
  const backupRef = `refs/heads/${backupBranch}`
  // A backup someone checked out or moved since Sync is theirs now.
  const backupUse = await git.readBranchUse(repoPath, backupRef, true).catch(() => undefined)
  const backupFree = backupUse !== undefined && !backupUse.reserved && !backupUse.ownerPath
  const deleted = backupFree && (await deleteRefIfAt(git, repoPath, backupRef, localOid))
  return { ok: true, backupKept: !deleted }
}

/** A failure when the branch is no longer at `expectedOid` or a checkout or rebase now owns it. */
async function checkBranchStillAt(
  git: LocalBaseBranchGit,
  repoPath: string,
  fullRef: string,
  expectedOid: string
): Promise<LocalBaseBranchSyncFailure | undefined> {
  if ((await readBranchTip(git, repoPath, fullRef)) !== expectedOid) {
    return { ok: false, reason: 'changed' }
  }
  const use = await git.readBranchUse(repoPath, fullRef, true)
  return use.reserved || use.ownerPath ? { ok: false, reason: 'checked_out' } : undefined
}

async function readBranchTip(
  git: LocalBaseBranchGit,
  repoPath: string,
  fullRef: string
): Promise<string | undefined> {
  try {
    return await revParseCommit(git, repoPath, fullRef)
  } catch {
    return undefined
  }
}

async function createBackupBranch(
  git: LocalBaseBranchGit,
  repoPath: string,
  localBranch: string,
  oid: string
): Promise<string> {
  // Why zeros of the oid's length: the create-only CAS, valid for SHA-1 and SHA-256 repos alike.
  const absent = '0'.repeat(oid.length)
  for (let attempt = 1; attempt <= MAX_BACKUP_SUFFIX; attempt += 1) {
    const name = backupBranchCandidate(localBranch, attempt)
    const fullRef = `refs/heads/${name}`
    if (await isBranchNameTaken(git, repoPath, fullRef)) {
      continue
    }
    try {
      await retryOnGitLockContention(() =>
        git.exec(
          [
            ...NO_HOOKS,
            'update-ref',
            '-m',
            `orca: back up ${localBranch} before sync`,
            fullRef,
            oid,
            absent
          ],
          repoPath
        )
      )
      return name
    } catch (error) {
      // Another writer took the name between the check and the create: try the next one.
      if (!(await isBranchNameTaken(git, repoPath, fullRef))) {
        throw error
      }
    }
  }
  throw new Error(`No free backup branch name for ${localBranch}`)
}

/** A name is taken by the ref itself or by any ref nested under it (`<name>/x`). */
async function isBranchNameTaken(
  git: LocalBaseBranchGit,
  repoPath: string,
  fullRef: string
): Promise<boolean> {
  if (!(await isRefProvenAbsent(git, repoPath, fullRef))) {
    return true
  }
  const { stdout } = await git.exec(
    ['for-each-ref', '--count=1', '--format=%(refname)', `${fullRef}/`],
    repoPath
  )
  return stdout.trim().length > 0
}

async function deleteRefIfAt(
  git: LocalBaseBranchGit,
  repoPath: string,
  fullRef: string,
  oid: string
): Promise<boolean> {
  try {
    await retryOnGitLockContention(() =>
      git.exec([...NO_HOOKS, 'update-ref', '-d', fullRef, oid], repoPath)
    )
    return true
  } catch {
    return false
  }
}

function failure(error: unknown): LocalBaseBranchSyncFailure {
  const stderr = readGitCommandFailureStderr(error)?.trim()
  const message = stderr || (error instanceof Error ? error.message : String(error))
  return { ok: false, reason: 'error', message: message.slice(0, 2000) }
}
