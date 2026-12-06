import { readdir, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { waitForPromiseWithSignal } from '../../concurrency/abort-signal-reason'
import {
  isMissingGitAdminEntry,
  resolveGitCommonDirectory,
  type GitAdminReadOptions
} from '../metadata/git-common-directory'
import {
  type AdminRefReadResult,
  COMMIT_ID_PATTERN,
  decodeStrictUtf8,
  isAbortedError,
  isBranchReservedInGitDirEntries,
  isSafeRelativeRefPath,
  parseSymrefTarget,
  readAdminRefFile,
  runBoundedWhile,
  tryReadOrFallback
} from './git-worktree-ref-reader'

const ADMIN_SCAN_CONCURRENCY = 16
const MAX_SYMREF_HOPS = 5
const PER_WORKTREE_REF_PATTERN = /^refs\/(?:worktree|bisect|rewritten)\//

export type WorktreeAdminBranchUsage =
  | { status: 'free' }
  | { status: 'in-use' }
  | {
      status: 'fallback'
      watchedBranches: string[]
      caseInsensitive: boolean
    }

type TargetAliasResolution =
  | { kind: 'resolved'; aliasedBranch: string | null }
  | { kind: 'unresolved-alias' }
  | { kind: 'fallback' }

async function resolveTargetBranchAlias(
  commonDir: string,
  branchName: string,
  signal?: AbortSignal
): Promise<TargetAliasResolution> {
  let currentRef = `refs/heads/${branchName}`
  let aliasedBranch: string | null = null
  const seen = new Set<string>([currentRef])
  for (let hop = 0; ; hop += 1) {
    const read = await tryReadOrFallback(
      () => readAdminRefFile(path.join(commonDir, ...currentRef.split('/')), signal),
      signal,
      null
    )
    if (!read) {
      return aliasedBranch ? { kind: 'unresolved-alias' } : { kind: 'fallback' }
    }
    if (read.kind === 'unresolved') {
      return { kind: 'unresolved-alias' }
    }
    if (read.kind === 'missing' || !read.value.startsWith('ref: ')) {
      return { kind: 'resolved', aliasedBranch }
    }
    const nextRef = hop < MAX_SYMREF_HOPS ? parseSymrefTarget(read.value) : null
    if (!nextRef || !nextRef.startsWith('refs/heads/') || seen.has(nextRef)) {
      return { kind: 'unresolved-alias' }
    }
    seen.add(nextRef)
    currentRef = nextRef
    aliasedBranch = nextRef.slice('refs/heads/'.length)
  }
}

async function listGitAdminDirs(
  commonDir: string,
  signal?: AbortSignal
): Promise<{ gitDir: string; isMain: boolean }[] | null> {
  try {
    // Enumerate raw bytes so non-UTF-8 admin directory names fall back instead of producing U+FFFD paths.
    const entries = await waitForPromiseWithSignal(
      readdir(path.join(commonDir, 'worktrees'), { withFileTypes: true, encoding: 'buffer' }),
      signal
    )
    const dirs: { gitDir: string; isMain: boolean }[] = [{ gitDir: commonDir, isMain: true }]
    for (const entry of entries) {
      if (entry.isSymbolicLink()) {
        return null
      }
      if (!entry.isDirectory()) {
        continue
      }
      const name = decodeStrictUtf8(entry.name)
      if (name === null) {
        return null
      }
      dirs.push({ gitDir: path.join(commonDir, 'worktrees', name), isMain: false })
    }
    return dirs
  } catch (error) {
    if (isMissingGitAdminEntry(error)) {
      return [{ gitDir: commonDir, isMain: true }]
    }
    if (isAbortedError(error, signal)) {
      throw error
    }
    return null
  }
}

/** Probe worktree admin files directly to avoid `git worktree list --porcelain` when a branch is provably free. */
export async function probeBranchUsageFromWorktreeAdmin(
  repoPath: string,
  branchName: string,
  options: GitAdminReadOptions = {}
): Promise<WorktreeAdminBranchUsage> {
  const signal = options.signal
  signal?.throwIfAborted()
  const fallback = (
    watchedBranches: string[] = [branchName],
    caseInsensitive = false
  ): WorktreeAdminBranchUsage => ({ status: 'fallback', watchedBranches, caseInsensitive })

  if (process.env.GIT_DIR || process.env.GIT_COMMON_DIR || !isSafeRelativeRefPath(branchName)) {
    return fallback()
  }
  const rawCommonDir = await tryReadOrFallback(
    () => resolveGitCommonDirectory(repoPath, options),
    signal,
    null
  )
  if (!rawCommonDir) {
    return fallback()
  }
  const commonDir = await tryReadOrFallback(
    () => waitForPromiseWithSignal(realpath(rawCommonDir), signal),
    signal,
    rawCommonDir
  )
  const caseInsensitive = await tryReadOrFallback(
    async (): Promise<boolean | null> => {
      try {
        await waitForPromiseWithSignal(stat(path.join(commonDir, 'head')), signal)
        return true
      } catch (error) {
        if (isMissingGitAdminEntry(error)) {
          return false
        }
        throw error
      }
    },
    signal,
    null
  )
  if (caseInsensitive === null) {
    return fallback()
  }
  const foldRef = caseInsensitive ? (ref: string) => ref.toLowerCase() : (ref: string) => ref

  // Follow loose symrefs on the target branch itself because `update-ref -d` dereferences them.
  const aliasResolution = await resolveTargetBranchAlias(commonDir, branchName, signal)
  if (aliasResolution.kind === 'unresolved-alias') {
    return { status: 'in-use' }
  }
  if (aliasResolution.kind === 'fallback') {
    return fallback([branchName], caseInsensitive)
  }
  const watchedBranches = aliasResolution.aliasedBranch
    ? [branchName, aliasResolution.aliasedBranch]
    : [branchName]

  const gitDirs = await listGitAdminDirs(commonDir, signal)
  if (!gitDirs) {
    return fallback(watchedBranches, caseInsensitive)
  }

  const watchedBranchSet = new Set(watchedBranches.map(foldRef))
  const watchedTargetRefs = new Set(
    watchedBranches.map((branch) => foldRef(`refs/heads/${branch}`))
  )

  let needsFallback = false
  const shouldStop = (): boolean => signal?.aborted === true || needsFallback
  const otherHeadRefs: [gitDir: string, ref: string][] = []

  await runBoundedWhile(gitDirs, ADMIN_SCAN_CONCURRENCY, shouldStop, async ({ gitDir, isMain }) => {
    // Read HEAD before listing reservation markers so a concurrent detach-after-marker-write cannot slip past both.
    const headRead = await tryReadOrFallback(
      () => readAdminRefFile(path.join(gitDir, 'HEAD'), signal),
      signal,
      null
    )
    if (!headRead || headRead.kind === 'unresolved') {
      needsFallback = true
      return
    }
    let symrefHead: string | null = null
    if (headRead.kind === 'missing') {
      if (isMain) {
        needsFallback = true
        return
      }
    } else if (!COMMIT_ID_PATTERN.test(headRead.value)) {
      const ref = parseSymrefTarget(headRead.value)
      if (!ref || watchedTargetRefs.has(foldRef(ref))) {
        needsFallback = true
        return
      }
      symrefHead = ref
    }

    const names = await tryReadOrFallback(
      () => waitForPromiseWithSignal(readdir(gitDir), signal),
      signal,
      null
    )
    if (!names || (isMain && names.some((name) => name.toLowerCase() === 'reftable'))) {
      needsFallback = true
      return
    }
    const reserved = await tryReadOrFallback<boolean | 'error'>(
      () => isBranchReservedInGitDirEntries(gitDir, names, watchedBranchSet, foldRef, signal),
      signal,
      'error'
    )
    if (reserved === 'error' || reserved) {
      needsFallback = true
      return
    }
    if (symrefHead) {
      otherHeadRefs.push([gitDir, symrefHead])
    }
  })

  signal?.throwIfAborted()
  if (needsFallback) {
    return fallback(watchedBranches, caseInsensitive)
  }

  const looseRefCache = new Map<string, Promise<AdminRefReadResult>>()
  const readLooseRef = (baseDir: string, ref: string): Promise<AdminRefReadResult> => {
    const fullPath = path.join(baseDir, ...ref.split('/'))
    let pending = looseRefCache.get(fullPath)
    if (!pending) {
      pending = readAdminRefFile(fullPath, signal)
      looseRefCache.set(fullPath, pending)
    }
    return pending
  }

  await runBoundedWhile(
    otherHeadRefs,
    ADMIN_SCAN_CONCURRENCY,
    shouldStop,
    async ([gitDir, startRef]) => {
      let currentRef = startRef
      let seen: Set<string> | undefined
      for (let hop = 0; hop <= MAX_SYMREF_HOPS && !shouldStop(); hop += 1) {
        const baseDir = PER_WORKTREE_REF_PATTERN.test(currentRef) ? gitDir : commonDir
        const loose = await tryReadOrFallback(() => readLooseRef(baseDir, currentRef), signal, null)
        if (!loose || loose.kind === 'unresolved') {
          needsFallback = true
          return
        }
        if (loose.kind === 'missing' || !loose.value.startsWith('ref: ')) {
          return
        }
        const nextRef = parseSymrefTarget(loose.value)
        if (!nextRef) {
          needsFallback = true
          return
        }
        seen ??= new Set([startRef])
        if (seen.has(nextRef)) {
          return
        }
        seen.add(nextRef)
        if (watchedTargetRefs.has(foldRef(nextRef))) {
          needsFallback = true
          return
        }
        currentRef = nextRef
      }
      if (!shouldStop()) {
        needsFallback = true
      }
    }
  )

  signal?.throwIfAborted()
  return needsFallback ? fallback(watchedBranches, caseInsensitive) : { status: 'free' }
}
