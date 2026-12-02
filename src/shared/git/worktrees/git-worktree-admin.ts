import type { Dirent } from 'node:fs'
import { lstat, readdir, realpath } from 'node:fs/promises'
import path from 'node:path'
import { waitForPromiseWithSignal } from '../../concurrency/abort-signal-reason'
import {
  isMissingGitAdminEntry,
  readGitAdminFile,
  resolveGitCommonDirectory,
  type GitAdminReadOptions
} from '../metadata/git-common-directory'
import { resolveGitMetadataPath, resolveWorktreeHostPath } from '../metadata/git-metadata-path'
import { parseGitdirMarkerPayload } from '../metadata/gitdir-marker-payload'
import { mapWithConcurrency } from '../../concurrency/map-with-concurrency'
import {
  foldWslUncPathCaseInsensitiveParts,
  parseWslUncPath,
  toWindowsWslDrivePath
} from '../../file-access/wsl-paths'
import type { GitWorktreeInfo } from '../../worktree/types'

const ADMIN_READ_CONCURRENCY = 8
type WorktreeAdminDirectory = {
  gitDir: string
  gitFilePath?: string
  worktreePath?: string
  isMain?: true
}

function hostPathLib(platform: NodeJS.Platform = process.platform) {
  return platform === 'win32' ? path.win32 : path.posix
}

function hostPathKey(value: string, platform: NodeJS.Platform = process.platform): string {
  const unc = parseWslUncPath(value)
  const drive = unc ? toWindowsWslDrivePath(unc.linuxPath) : null
  const normalized = hostPathLib(platform).resolve(drive ?? value)
  return (
    foldWslUncPathCaseInsensitiveParts(normalized) ??
    (platform === 'win32' || drive ? normalized.toLowerCase() : normalized)
  )
}

async function readWorktreeAdminDirectories(
  repoPath: string,
  options: GitAdminReadOptions,
  requireDirectDirectories = false
): Promise<WorktreeAdminDirectory[]> {
  const rawCommonDir = await resolveGitCommonDirectory(repoPath, options)
  if (!rawCommonDir) {
    throw new Error('Cannot read Git worktree administrative directory.')
  }
  const commonDir = await waitForPromiseWithSignal(realpath(rawCommonDir), options.signal).catch(
    () => rawCommonDir
  )
  const adminDir = path.join(commonDir, 'worktrees')
  let entries: Dirent[]
  try {
    entries = await waitForPromiseWithSignal(
      readdir(adminDir, { withFileTypes: true }),
      options.signal
    )
  } catch (error) {
    if (isMissingGitAdminEntry(error)) {
      return [{ gitDir: commonDir, isMain: true }]
    }
    throw error
  }
  if (requireDirectDirectories && entries.some((entry) => entry.isSymbolicLink())) {
    throw new Error('Cannot verify linked worktree administration.')
  }
  const linked = await mapWithConcurrency(
    entries.filter((entry) => entry.isDirectory()),
    ADMIN_READ_CONCURRENCY,
    async (entry): Promise<WorktreeAdminDirectory> => {
      const gitDir = path.join(adminDir, entry.name)
      const gitdir = await readGitAdminFile(path.join(gitDir, 'gitdir'), options.signal)
      const target = gitdir && resolveGitMetadataPath(gitDir, gitdir, options)
      return {
        gitDir,
        ...(target
          ? { gitFilePath: target, worktreePath: hostPathLib(options.platform).dirname(target) }
          : {})
      }
    }
  )
  return [{ gitDir: commonDir, isMain: true }, ...linked]
}

/** Recheck that a previously resolved admin directory still points back to the same worktree path. */
export async function doesLinkedWorktreeAdminMatchPath(
  adminDir: string,
  worktreePath: string,
  options: GitAdminReadOptions = {},
  backlinkBase = adminDir
): Promise<boolean> {
  const hostPath = resolveWorktreeHostPath(worktreePath, options)
  if (!hostPath) {
    return false
  }
  const gitdir = await readGitAdminFile(path.join(adminDir, 'gitdir'), options.signal)
  const target = gitdir && resolveGitMetadataPath(backlinkBase, gitdir, options)
  const pathLib = hostPathLib(options.platform)
  return (
    !!target &&
    pathLib.basename(target) === '.git' &&
    hostPathKey(pathLib.dirname(target), options.platform) ===
      hostPathKey(hostPath, options.platform)
  )
}

/** Use the checkout's own Git pointer when available, so unrelated admin entries need no scan. */
export async function findCheckoutWorktreeGitDirectory(
  repoPath: string,
  worktreePath: string,
  options: GitAdminReadOptions
): Promise<string | null> {
  const marker = await readGitAdminFile(path.join(worktreePath, '.git'), options.signal)
  if (marker === null) {
    return findLinkedWorktreeGitDirectory(repoPath, worktreePath, options)
  }
  const gitdir = parseGitdirMarkerPayload(marker)
  const adminDir = gitdir && resolveGitMetadataPath(worktreePath, gitdir, options)
  const commonDir = await resolveGitCommonDirectory(repoPath, options)
  if (!adminDir || !commonDir) {
    throw new Error('Cannot verify linked worktree administration.')
  }
  const adminEntry = await waitForPromiseWithSignal(lstat(adminDir), options.signal).catch(
    (error: unknown) => {
      if (isMissingGitAdminEntry(error)) {
        return null
      }
      throw error
    }
  )
  if (adminEntry === null) {
    return findLinkedWorktreeGitDirectory(repoPath, worktreePath, options)
  }
  if (!adminEntry.isDirectory()) {
    throw new Error('Cannot verify linked worktree administration.')
  }
  const canonicalAdminDir = await assertDirectLinkedWorktreeAdmin(commonDir, adminDir, options)
  if (!(await doesLinkedWorktreeAdminMatchPath(canonicalAdminDir, worktreePath, options))) {
    throw new Error('Cannot verify linked worktree administration.')
  }
  return canonicalAdminDir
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
  await assertDirectLinkedWorktreeAdmin(directories[0].gitDir, entry.gitDir, options)
  return entry.gitDir
}

async function assertDirectLinkedWorktreeAdmin(
  commonGitDir: string,
  adminDir: string,
  options: GitAdminReadOptions
): Promise<string> {
  const [commonDir, gitDir, backlink] = await Promise.all([
    waitForPromiseWithSignal(realpath(commonGitDir), options.signal),
    waitForPromiseWithSignal(realpath(adminDir), options.signal),
    waitForPromiseWithSignal(lstat(path.join(adminDir, 'gitdir')), options.signal)
  ])
  const relative = path.relative(commonDir, gitDir).split(path.sep)
  if (relative.length !== 2 || relative[0] !== 'worktrees' || !relative[1] || !backlink.isFile()) {
    throw new Error('Cannot verify linked worktree administration.')
  }
  options.signal?.throwIfAborted()
  return gitDir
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
  await mapWithConcurrency(directories, ADMIN_READ_CONCURRENCY, async (entry) => {
    if (!entry.worktreePath) {
      return
    }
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

function updateRefsReserveBranch(contents: string | null, branchName: string): boolean {
  if (!contents) {
    return false
  }
  const lines = contents.split(/\r?\n/)
  if (lines.at(-1) === '') {
    lines.pop()
  }
  if (lines.length % 3 !== 0) {
    throw new Error('Cannot verify rebase update-refs branch usage.')
  }
  let reserved = false
  for (let i = 0; i < lines.length; i += 3) {
    const ref = lines[i]
    const before = lines[i + 1] ?? ''
    const after = lines[i + 2] ?? ''
    if (
      !ref ||
      !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(before) ||
      !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i.test(after) ||
      before.length !== after.length
    ) {
      throw new Error('Cannot verify rebase update-refs branch usage.')
    }
    reserved ||= ref === `refs/heads/${branchName}`
  }
  return reserved
}

/** Rebase and bisect reserve branches even when HEAD no longer points to them. */
export async function isBranchReservedByWorktreeOperation(
  repoPath: string,
  branchName: string,
  worktrees: GitWorktreeInfo[],
  options: GitAdminReadOptions = {}
): Promise<boolean> {
  const nonBare = worktrees.filter((worktree) => !worktree.isBare)
  if (nonBare.length === 0) {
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
  const matches = await mapWithConcurrency(relevant, ADMIN_READ_CONCURRENCY, async (entry) => {
    const [rebaseMerge, rebaseApply, bisect, updateRefs] = await Promise.all(
      [
        'rebase-merge/head-name',
        'rebase-apply/head-name',
        'BISECT_START',
        'rebase-merge/update-refs'
      ].map((name) => readGitAdminFile(path.join(entry.gitDir, ...name.split('/')), options.signal))
    )
    const reserved = updateRefsReserveBranch(updateRefs, branchName)
    return (
      reserved ||
      [rebaseMerge, rebaseApply, bisect].some(
        (marker) => marker?.trim().replace(/^refs\/heads\//, '') === branchName
      )
    )
  })
  options.signal?.throwIfAborted()
  return matches.some(Boolean)
}
