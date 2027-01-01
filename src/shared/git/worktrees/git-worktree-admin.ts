import type { Dirent } from 'node:fs'
import { lstat, readdir, realpath } from 'node:fs/promises'
import path from 'node:path'
import { waitForPromiseWithSignal } from '../../concurrency/abort-signal-reason'
import {
  readGitAdminFile,
  resolveGitCommonDirectory,
  type GitAdminReadOptions
} from '../metadata/git-common-directory'
import { resolveGitMetadataPath, resolveWorktreeHostPath } from '../metadata/git-metadata-path'
import {
  mapWithConcurrency,
  mapWithConcurrencyUntilFailure
} from '../../concurrency/map-with-concurrency'
import { foldDarwinPrivateTmp } from '../../file-access/cross-platform-path'
import {
  foldWslUncPathCaseInsensitiveParts,
  parseWslUncPath,
  toWindowsWslDrivePath
} from '../../file-access/wsl-paths'
import type { GitWorktreeInfo } from '../../worktree/types'
import { isBranchReservedInGitDirEntries } from './git-worktree-ref-reader'
import { isDefinitiveAbsence } from '../../errors/definitive-filesystem-absence'

const ADMIN_READ_CONCURRENCY = 8

export type WorktreeAdminDirectory = {
  gitDir: string
  /** The `gitdir` text as Git wrote it; Git lists the worktree under this spelling. */
  backlink?: string
  gitFilePath?: string
  worktreePath?: string
  isMain?: true
}

function hostPathLib(platform: NodeJS.Platform = process.platform) {
  return platform === 'win32' ? path.win32 : path.posix
}

/** Equal for every spelling of one path on this host. */
export function hostPathKey(value: string, platform: NodeJS.Platform = process.platform): string {
  const unc = parseWslUncPath(value)
  const drive = unc ? toWindowsWslDrivePath(unc.linuxPath) : null
  const normalized = foldDarwinPrivateTmp(hostPathLib(platform).resolve(drive ?? value), platform)
  return (
    foldWslUncPathCaseInsensitiveParts(normalized) ??
    (platform === 'win32' || drive ? normalized.toLowerCase() : normalized)
  )
}

export async function listWorktreeAdminDirs(
  repoPath: string,
  options: GitAdminReadOptions,
  requireDirectDirectories = false
): Promise<{ commonDir: string; linkedDirs: string[] }> {
  const rawCommonDir = await resolveGitCommonDirectory(repoPath, options)
  if (!rawCommonDir) {
    throw new Error('Cannot read Git worktree administrative directory.')
  }
  options.beforeTouch?.()
  const commonDir = await waitForPromiseWithSignal(realpath(rawCommonDir), options.signal).catch(
    () => rawCommonDir
  )
  const adminDir = path.join(commonDir, 'worktrees')
  let entries: Dirent[]
  options.beforeTouch?.()
  try {
    entries = await waitForPromiseWithSignal(
      readdir(adminDir, { withFileTypes: true }),
      options.signal
    )
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return { commonDir, linkedDirs: [] }
    }
    throw error
  }
  if (requireDirectDirectories && entries.some((entry) => entry.isSymbolicLink())) {
    throw new Error('Cannot verify linked worktree administration.')
  }
  return {
    commonDir,
    linkedDirs: entries
      .filter((entry) => entry.isDirectory())
      .map((entry) => path.join(adminDir, entry.name))
  }
}

export async function readLinkedWorktreeAdmin(
  gitDir: string,
  options: GitAdminReadOptions
): Promise<WorktreeAdminDirectory> {
  options.beforeTouch?.()
  const gitdir = await readGitAdminFile(path.join(gitDir, 'gitdir'), options.signal).catch(
    (error: unknown) => {
      // Git skips a registration whose backlink is a directory.
      if (error instanceof Error && 'code' in error && error.code === 'EISDIR') {
        return null
      }
      throw error
    }
  )
  const target = gitdir && resolveGitMetadataPath(gitDir, gitdir, options)
  return {
    gitDir,
    ...(target
      ? {
          backlink: gitdir.trimEnd(),
          gitFilePath: target,
          worktreePath: hostPathLib(options.platform).dirname(target)
        }
      : {})
  }
}

export async function readWorktreeAdminDirectories(
  repoPath: string,
  options: GitAdminReadOptions,
  requireDirectDirectories = false,
  concurrency = ADMIN_READ_CONCURRENCY
): Promise<WorktreeAdminDirectory[]> {
  const { commonDir, linkedDirs } = await listWorktreeAdminDirs(
    repoPath,
    options,
    requireDirectDirectories
  )
  // Until-failure: once `beforeTouch` refuses, no other worker starts a touch, and the read settles
  // only after the in-flight ones do, so its caller's checks still cover them.
  const linked = await mapWithConcurrencyUntilFailure(linkedDirs, concurrency, (gitDir) =>
    readLinkedWorktreeAdmin(gitDir, options)
  )
  return [{ gitDir: commonDir, isMain: true }, ...linked]
}

/** Paths of the linked worktrees a repo's administration names, without reading those paths. */
export async function listLinkedWorktreePaths(
  repoPath: string,
  options: GitAdminReadOptions = {}
): Promise<string[]> {
  const directories = await readWorktreeAdminDirectories(repoPath, options)
  return directories.flatMap((entry) => entry.worktreePath ?? [])
}

/** Recheck that a previously resolved admin directory still points back to the same worktree path. */
export async function doesLinkedWorktreeAdminMatchPath(
  adminDir: string,
  worktreePath: string,
  options: GitAdminReadOptions = {},
  relativeBaseDir: string = adminDir
): Promise<boolean> {
  const hostPath = resolveWorktreeHostPath(worktreePath, options)
  if (!hostPath) {
    return false
  }
  const gitdir = await readGitAdminFile(path.join(adminDir, 'gitdir'), options.signal)
  const target = gitdir && resolveGitMetadataPath(relativeBaseDir, gitdir, options)
  const pathLib = hostPathLib(options.platform)
  return (
    !!target &&
    pathLib.basename(target) === '.git' &&
    hostPathKey(pathLib.dirname(target), options.platform) ===
      hostPathKey(hostPath, options.platform)
  )
}

/** A missing checkout still has a backlink in its owning repository's administration. */
export async function findLinkedWorktreeGitDirectory(
  repoPath: string,
  worktreePath: string,
  options: GitAdminReadOptions = {}
): Promise<string | null> {
  const hostPath = resolveWorktreeHostPath(worktreePath, options)
  if (!hostPath) {
    return null
  }
  const directories = await readWorktreeAdminDirectories(repoPath, options, true)
  const targetKey = hostPathKey(hostPath, options.platform)
  const matches = directories.filter(
    (entry) => entry.worktreePath && hostPathKey(entry.worktreePath, options.platform) === targetKey
  )
  if (matches.length === 0) {
    return null
  }
  const entry = matches[0]
  const pathLib = hostPathLib(options.platform)
  if (
    matches.length !== 1 ||
    !entry.gitFilePath ||
    pathLib.basename(entry.gitFilePath) !== '.git'
  ) {
    throw new Error('Cannot verify linked worktree administration.')
  }
  const [commonDir, gitDir, backlink] = await Promise.all([
    waitForPromiseWithSignal(realpath(directories[0].gitDir), options.signal),
    waitForPromiseWithSignal(realpath(entry.gitDir), options.signal),
    waitForPromiseWithSignal(lstat(path.join(entry.gitDir, 'gitdir')), options.signal)
  ])
  const relative = path.relative(commonDir, gitDir).split(path.sep)
  if (relative.length !== 2 || relative[0] !== 'worktrees' || !relative[1] || !backlink.isFile()) {
    throw new Error('Cannot verify linked worktree administration.')
  }
  options.signal?.throwIfAborted()
  return entry.gitDir
}

/** Older porcelain omits locks; the marker remains the authoritative ownership proof. */
export async function annotateWorktreeLocksFromAdmin(
  repoPath: string,
  worktrees: GitWorktreeInfo[],
  options: GitAdminReadOptions = {}
): Promise<GitWorktreeInfo[]> {
  if (!worktrees.some((worktree) => !worktree.isMainWorktree && !worktree.locked)) {
    return worktrees
  }
  const directories = await readWorktreeAdminDirectories(repoPath, options)
  const locks = new Map<string, string>()
  // Until-failure, as in readWorktreeAdminDirectories: a refusal stops the other workers' touches.
  await mapWithConcurrencyUntilFailure(directories, ADMIN_READ_CONCURRENCY, async (entry) => {
    if (!entry.worktreePath) {
      return
    }
    options.beforeTouch?.()
    const reason = await readGitAdminFile(path.join(entry.gitDir, 'locked'), options.signal)
    if (reason !== null) {
      locks.set(hostPathKey(entry.worktreePath), reason.trim())
    }
  })
  options.signal?.throwIfAborted()
  return worktrees.map((worktree) => {
    const hostPath = resolveWorktreeHostPath(worktree.path, options)
    const reason = hostPath ? locks.get(hostPathKey(hostPath)) : undefined
    return reason === undefined
      ? worktree
      : { ...worktree, locked: true, ...(reason ? { lockReason: reason } : {}) }
  })
}

/** Rebase and bisect reserve branches even when HEAD no longer points to them. */
export async function isAnyBranchReservedByWorktreeOperation(
  repoPath: string,
  branchNames: readonly string[],
  worktrees: GitWorktreeInfo[],
  options: GitAdminReadOptions = {},
  caseInsensitive = false
): Promise<boolean> {
  const nonBare = worktrees.filter((worktree) => !worktree.isBare)
  if (nonBare.length === 0 || branchNames.length === 0) {
    return false
  }
  const targets = new Set(
    nonBare.map((worktree) => {
      const hostPath = resolveWorktreeHostPath(worktree.path, options)
      return hostPath ? hostPathKey(hostPath) : worktree.path
    })
  )
  const directories = await readWorktreeAdminDirectories(repoPath, options)
  const relevant = directories.filter((entry) =>
    entry.isMain
      ? nonBare.some((worktree) => worktree.isMainWorktree)
      : entry.worktreePath && targets.has(hostPathKey(entry.worktreePath))
  )
  if (relevant.length < nonBare.length) {
    throw new Error('Cannot verify worktree branch usage.')
  }
  const foldBranch = caseInsensitive ? (name: string) => name.toLowerCase() : (name: string) => name
  const watchedBranchNames = new Set(branchNames.map(foldBranch))
  const matches = await mapWithConcurrency(relevant, ADMIN_READ_CONCURRENCY, async (entry) => {
    let entries: string[]
    try {
      entries = await waitForPromiseWithSignal(readdir(entry.gitDir), options.signal)
    } catch (error) {
      if (isDefinitiveAbsence(error)) {
        return false
      }
      throw error
    }
    return isBranchReservedInGitDirEntries(
      entry.gitDir,
      entries,
      watchedBranchNames,
      foldBranch,
      options.signal
    )
  })
  options.signal?.throwIfAborted()
  return matches.some(Boolean)
}
