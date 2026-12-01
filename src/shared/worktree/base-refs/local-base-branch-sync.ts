import { readGitCommandFailureStderr } from '../../git/commands/git-command-failure-text'
import { retryOnGitLockContention } from '../../git/commands/git-lock-contention'
import { isShowRefNoMatchError } from '../../git/refs/git-show-ref-no-match'
import {
  isProvenCompleteRepo,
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

export type LocalBaseBranchSyncFailureReason =
  /** The branch moved since the card counted it. */
  | 'changed'
  /** A checkout, rebase or bisect owns the branch. */
  | 'checked_out'
  /** Orca could not tell whether a checkout owns the branch, so it did not write. */
  | 'unverifiable'
  /** The repo or refs no longer qualify (shallow, symbolic branch, nothing local-only, bad ids). */
  | 'not_eligible'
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
      /** A checkout claimed the branch in the instant before the write; its files were not touched. */
      checkedOutAfter?: true
    }
  | LocalBaseBranchSyncFailure
  /** Git's answer was lost and the refs match neither before nor after; nothing is deleted. */
  | { status: 'uncertain'; backupBranch?: string }

export type LocalBaseBranchUndoResult =
  | { status: 'restored'; backupBranch: string }
  | LocalBaseBranchSyncFailure
  | { status: 'uncertain'; backupBranch: string }

const MAX_BACKUP_SUFFIX = 100
const MAX_NAME_RACES = 3
// Why: update-ref runs the reference-transaction hook; this action must never run repo code.
const NO_HOOKS = ['-c', 'core.hooksPath=/dev/null']
const FULL_OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const ZERO_OID = /^0+$/

export function backupBranchCandidate(localBranch: string, attempt: number): string {
  return attempt <= 1 ? `${localBranch}-backup` : `${localBranch}-backup-${attempt}`
}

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
    const tip = await readTip(git, repoPath, fullRef)
    if (tip === localOid) {
      return { status: 'restored', backupBranch }
    }
    if (tip === remoteOid) {
      return failure('error', error)
    }
    return tip === undefined
      ? { status: 'uncertain', backupBranch }
      : { status: 'failed', reason: 'changed' }
  }
  return { status: 'restored', backupBranch }
}

async function synced(
  git: LocalBaseBranchGit,
  repoPath: string,
  fullRef: string,
  backupBranch: string
): Promise<LocalBaseBranchSyncResult> {
  // Git has no lock against a concurrent checkout; say so if one landed in the instant before the write.
  const use = await git.readBranchUse(repoPath, fullRef, true).catch(() => undefined)
  return use?.ownerPath || use?.reserved
    ? { status: 'synced', backupBranch, checkedOutAfter: true }
    : { status: 'synced', backupBranch }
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

async function checkEligible(
  git: LocalBaseBranchGit,
  repoPath: string,
  request: LocalBaseBranchSyncRequest
): Promise<LocalBaseBranchSyncFailure | undefined> {
  const invalid = await checkIdsAndRef(git, repoPath, request)
  if (invalid) {
    return invalid
  }
  const { localOid, remoteOid } = request
  if ((await revParseCommit(git, repoPath, remoteOid)) !== remoteOid) {
    return { status: 'failed', reason: 'not_eligible' }
  }
  // A shallow boundary makes old commits look local-only; only a proven-complete repo with real local commits qualifies.
  if (!(await isProvenCompleteRepo(git, repoPath))) {
    return { status: 'failed', reason: 'not_eligible' }
  }
  const { stdout } = await git.exec(['rev-list', '--count', `${remoteOid}..${localOid}`], repoPath)
  return Number.parseInt(stdout.trim(), 10) > 0
    ? undefined
    : { status: 'failed', reason: 'not_eligible' }
}

/** Full, nonzero ids and a branch that is a valid, direct (non-symbolic) ref. */
async function checkIdsAndRef(
  git: LocalBaseBranchGit,
  repoPath: string,
  { localBranch, localOid, remoteOid }: LocalBaseBranchSyncRequest
): Promise<LocalBaseBranchSyncFailure | undefined> {
  const validOid = (oid: string) => FULL_OID.test(oid) && !ZERO_OID.test(oid)
  if (!validOid(localOid) || !validOid(remoteOid) || localOid.length !== remoteOid.length) {
    return { status: 'failed', reason: 'not_eligible' }
  }
  const fullRef = `refs/heads/${localBranch}`
  await git.exec(['check-ref-format', fullRef], repoPath)
  try {
    await git.exec(['symbolic-ref', '-q', fullRef], repoPath)
    // A symbolic branch would move the ref it names.
    return { status: 'failed', reason: 'not_eligible' }
  } catch (error) {
    if (!isShowRefNoMatchError(error)) {
      throw error
    }
  }
  return undefined
}

/** A failure when the branch is no longer at `expectedOid` or a checkout, rebase or bisect owns it. */
async function checkBranchFreeAt(
  git: LocalBaseBranchGit,
  repoPath: string,
  fullRef: string,
  expectedOid: string
): Promise<LocalBaseBranchSyncFailure | undefined> {
  if ((await readTip(git, repoPath, fullRef)) !== expectedOid) {
    return { status: 'failed', reason: 'changed' }
  }
  const use = await git.readBranchUse(repoPath, fullRef, true)
  return use.reserved || use.ownerPath ? { status: 'failed', reason: 'checked_out' } : undefined
}

async function readTip(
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

async function refExists(
  git: LocalBaseBranchGit,
  repoPath: string,
  fullRef: string
): Promise<boolean> {
  try {
    await git.exec(['show-ref', '--verify', '--quiet', '--', fullRef], repoPath)
    return true
  } catch {
    return false
  }
}

/** The first `<branch>-backup[-N]` no branch takes, compared case-insensitively since macOS and Windows fold ref file names. */
async function pickBackupBranch(
  git: LocalBaseBranchGit,
  repoPath: string,
  localBranch: string
): Promise<string> {
  const { stdout } = await git.exec(
    ['for-each-ref', '--format=%(refname:lstrip=2)', 'refs/heads/'],
    repoPath
  )
  const taken = stdout
    .split('\n')
    .filter(Boolean)
    .map((name) => name.toLowerCase())
  for (let attempt = 1; attempt <= MAX_BACKUP_SUFFIX; attempt += 1) {
    const name = backupBranchCandidate(localBranch, attempt)
    const folded = name.toLowerCase()
    if (!taken.some((each) => each === folded || each.startsWith(`${folded}/`))) {
      return name
    }
  }
  throw new Error(`No free backup branch name for ${localBranch}`)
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
