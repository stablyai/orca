import { isShowRefNoMatchError } from '../../git/refs/git-show-ref-no-match'
import {
  isProvenCompleteRepo,
  isRefProvenAbsent,
  revParseCommit,
  type LocalBaseBranchGit
} from './local-base-branch-fast-forward'
import type {
  LocalBaseBranchSyncFailure,
  LocalBaseBranchSyncRequest
} from './local-base-branch-sync'

const MAX_BACKUP_SUFFIX = 100
const FULL_OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
const ZERO_OID = /^0+$/

function backupBranchCandidate(localBranch: string, attempt: number): string {
  return attempt <= 1 ? `${localBranch}-backup` : `${localBranch}-backup-${attempt}`
}

export async function checkEligible(
  git: LocalBaseBranchGit,
  repoPath: string,
  request: LocalBaseBranchSyncRequest
): Promise<LocalBaseBranchSyncFailure | undefined> {
  const invalid = await checkIdsAndRef(git, repoPath, request)
  if (invalid) {
    return invalid
  }
  const { localOid, remoteOid, remoteTrackingRef } = request
  if ((await revParseCommit(git, repoPath, remoteOid)) !== remoteOid) {
    return { status: 'failed', reason: 'not_eligible' }
  }
  // A fetch since the card was shown must not let Sync move the branch to a tip the remote left.
  if (
    remoteTrackingRef !== undefined &&
    (!(await isRemoteTrackingRef(git, repoPath, remoteTrackingRef)) ||
      (await remoteTrackingMoved(git, repoPath, request)))
  ) {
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
export async function checkIdsAndRef(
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
export async function checkBranchFreeAt(
  git: LocalBaseBranchGit,
  repoPath: string,
  fullRef: string,
  expectedOid: string
): Promise<LocalBaseBranchSyncFailure | undefined> {
  const tip = await readTip(git, repoPath, fullRef)
  // A read that failed is not proof the branch moved: report a Git error, which can be retried.
  if (tip === undefined && !(await isRefProvenAbsent(git, repoPath, fullRef))) {
    throw new Error(`Could not read ${fullRef}`)
  }
  if (tip !== expectedOid) {
    return { status: 'failed', reason: 'changed' }
  }
  const use = await git.readBranchUse(repoPath, fullRef, true)
  return use.reserved || use.ownerPath ? { status: 'failed', reason: 'checked_out' } : undefined
}

async function isRemoteTrackingRef(
  git: LocalBaseBranchGit,
  repoPath: string,
  ref: string
): Promise<boolean> {
  if (!ref.startsWith('refs/remotes/')) {
    return false
  }
  try {
    await git.exec(['check-ref-format', ref], repoPath)
    return true
  } catch (error) {
    if (isGitExit(error)) {
      return false
    }
    throw error
  }
}

/** Whether the remote-tracking branch no longer points at `remoteOid`, read by its exact name; a failed read throws. */
export async function remoteTrackingMoved(
  git: LocalBaseBranchGit,
  repoPath: string,
  { remoteTrackingRef, remoteOid }: LocalBaseBranchSyncRequest
): Promise<boolean> {
  if (remoteTrackingRef === undefined) {
    return false
  }
  try {
    const { stdout } = await git.exec(
      ['show-ref', '--verify', '--hash', '--', remoteTrackingRef],
      repoPath
    )
    return stdout.trim() !== remoteOid
  } catch (error) {
    if (await isRefProvenAbsent(git, repoPath, remoteTrackingRef)) {
      return true
    }
    throw error
  }
}

/** A numeric exit code means the Git process ran to its end; a transport or abandoned-worker error does not. */
export function isGitExit(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    typeof error.code === 'number' &&
    error.code > 0
  )
}

export async function readTip(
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

export async function refExists(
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
export async function pickBackupBranch(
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
    .map((name) => name.trim().toLowerCase())
    .filter(Boolean)
  for (let attempt = 1; attempt <= MAX_BACKUP_SUFFIX; attempt += 1) {
    const name = backupBranchCandidate(localBranch, attempt)
    const folded = name.toLowerCase()
    if (!taken.some((each) => each === folded || each.startsWith(`${folded}/`))) {
      return name
    }
  }
  throw new Error(`No free backup branch name for ${localBranch}`)
}
