import { errorMessage } from '../../errors/error-message'
import { readGitCommandFailureStderr } from '../commands/git-command-failure-text'
import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'
import { CARRY_IDENTITY, keepOutOfSnapshot } from './snapshot-tree-path-restore'
import type { WorkingTreeCarryResult } from './working-tree-carry-result'

export const CARRY_MAX_UNTRACKED_FILES = 2000
export const CARRY_MAX_UNTRACKED_BYTES = 200 * 1024 * 1024
const CARRY_DETAIL_MAX_LENGTH = 500

// Why: the io refuses to follow a symlinked parent folder; tagged so the carry knows nothing was written.
export const CARRY_SYMLINKED_ANCESTOR_CODE = 'CARRY_SYMLINKED_ANCESTOR'

export type WorkingTreeCarryGit = (args: string[], cwd: string, stdin?: string) => Promise<string>

export type WorkingTreeCarryIo = {
  git: WorkingTreeCarryGit
  /** Relative paths of the links Orca placed in this worktree. */
  findSharedLinks: (root: string) => Promise<readonly string[]>
  /** Which paths the ignore rules of this worktree match. */
  findIgnored: (root: string, relativePaths: string[]) => Promise<string[]>
  /** Entries that no longer exist count as zero. */
  sumEntrySizes: (root: string, relativePaths: readonly string[]) => Promise<number>
  /** Resolves to the entry's size, or to null, writing nothing, when it no longer exists. */
  copyEntry: (
    fromRoot: string,
    toRoot: string,
    relativePath: string,
    maxBytes: number
  ) => Promise<number | null>
  /** Whether the path holds anything besides the tracked files the stash removes. */
  isOccupied: (
    root: string,
    relativePath: string,
    removedPaths: ReadonlySet<string>
  ) => Promise<boolean>
  /** False for a linked worktree, whose `.git` is a file. */
  isStandaloneRepository: (root: string, relativePath: string) => Promise<boolean>
  findSymlinkedAncestor: (root: string, relativePath: string) => Promise<string | null>
}

function splitNulSeparated(output: string): string[] {
  return output.split('\0').filter((entry) => entry.length > 0)
}

// Why: git lists an untracked nested repo/in-tree worktree as one entry ending in '/', not its contents.
function isNestedRepositoryEntry(relativePath: string): boolean {
  return relativePath.endsWith('/')
}

function failureDetail(error: unknown): string {
  const text = readGitCommandFailureStderr(error)?.trim() || errorMessage(error)
  return sliceAtCodeUnitLimit(text, CARRY_DETAIL_MAX_LENGTH)
}

function excludePathspecs(links: readonly string[]): string[] {
  return ['--', '.', ...links.map((link) => `:(exclude,literal)${link}`)]
}

// Directory-only ignore rules cannot hide a link, so Orca's own links would read as changes.
async function readTargetStatus(
  io: WorkingTreeCarryIo,
  targetPath: string,
  links: readonly string[]
): Promise<string> {
  // Why: an explicit mode overrides status.showUntrackedFiles=no; `normal` still reports a folder holding only links.
  const untrackedFiles = links.length > 0 ? 'all' : 'normal'
  const args = ['status', '--porcelain', `--untracked-files=${untrackedFiles}`]
  return (await io.git([...args, ...excludePathspecs(links)], targetPath)).trim()
}

// Stash ignores submodules, so their changes have to be found separately.
async function readChangedSubmodules(
  io: WorkingTreeCarryIo,
  sourcePath: string
): Promise<string[]> {
  const fields = splitNulSeparated(
    await io.git(
      ['diff', '--raw', '-z', '--no-renames', '--ignore-submodules=none', 'HEAD'],
      sourcePath
    )
  )
  return fields.filter(
    (_, index) => index % 2 === 1 && /^:160000|^:\d+ 160000/.test(fields[index - 1])
  )
}

// Why: EEXIST means someone else's file is there; a symlinked-parent refusal wrote nothing.
function isCopyFailureWithoutWrite(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error.code === 'EEXIST' || error.code === CARRY_SYMLINKED_ANCESTOR_CODE)
  )
}

async function runForPaths(
  git: WorkingTreeCarryGit,
  root: string,
  command: string[],
  paths: readonly string[]
): Promise<string> {
  let output = ''
  for (let offset = 0; offset < paths.length; offset += 64) {
    const batch = paths.slice(offset, offset + 64)
    output += await git(['--literal-pathspecs', ...command, '--', ...batch], root)
  }
  return output
}

async function filterAsync<T>(
  items: readonly T[],
  keep: (item: T) => Promise<boolean>
): Promise<T[]> {
  const kept = await Promise.all(items.map(keep))
  return items.filter((_, index) => kept[index])
}

// Why: stash create/apply moves tracked edits as git objects (binary-safe, Git 2.25) without touching the source.
export async function carryWorkingTreeChanges(
  io: WorkingTreeCarryIo,
  sourcePath: string,
  targetPath: string
): Promise<WorkingTreeCarryResult> {
  try {
    return await carryChanges(io, sourcePath, targetPath)
  } catch (error) {
    // The write step reports its own failures, so anything thrown here happened before it.
    return { ok: false, reason: 'apply_failed', detail: failureDetail(error) }
  }
}

async function carryChanges(
  io: WorkingTreeCarryIo,
  sourcePath: string,
  targetPath: string
): Promise<WorkingTreeCarryResult> {
  const [sourceLinks, targetLinks] = await Promise.all([
    io.findSharedLinks(sourcePath),
    io.findSharedLinks(targetPath)
  ])
  const [sourceHead, targetHead, targetStatus] = await Promise.all([
    io.git(['rev-parse', 'HEAD'], sourcePath),
    io.git(['rev-parse', 'HEAD'], targetPath),
    readTargetStatus(io, targetPath, targetLinks)
  ])
  if (sourceHead.trim() !== targetHead.trim()) {
    return { ok: false, reason: 'base_mismatch' }
  }
  if (targetStatus !== '') {
    return { ok: false, reason: 'target_dirty' }
  }
  const untrackedEntries = splitNulSeparated(
    await io.git(
      [
        'ls-files',
        '--others',
        '--exclude-standard',
        '-z',
        ...excludePathspecs([...new Set([...sourceLinks, ...targetLinks])])
      ],
      sourcePath
    )
  )
  const untracked = untrackedEntries.filter((entry) => !isNestedRepositoryEntry(entry))
  if (
    untracked.length > CARRY_MAX_UNTRACKED_FILES ||
    (await io.sumEntrySizes(sourcePath, untracked)) > CARRY_MAX_UNTRACKED_BYTES
  ) {
    return { ok: false, reason: 'too_large' }
  }
  let stashCommit: string
  try {
    stashCommit = (await io.git([...CARRY_IDENTITY, 'stash', 'create'], sourcePath)).trim()
  } catch (error) {
    // Why: e.g. an intent-to-add entry makes stash create refuse; nothing has been written yet.
    return { ok: false, reason: 'source_snapshot_failed', detail: failureDetail(error) }
  }
  // Why: the parent may commit after the HEAD check; applying a stash made on that new commit silently drops it.
  const stashBase = await io.git(
    stashCommit ? ['rev-parse', `${stashCommit}^1`] : ['rev-parse', 'HEAD'],
    sourcePath
  )
  if (stashBase.trim() !== targetHead.trim()) {
    return { ok: false, reason: 'base_mismatch' }
  }
  // --no-renames keeps renamed paths in the deletion and addition sets.
  const readStashPaths = async (filter: string, commit: string): Promise<string[]> =>
    stashCommit
      ? splitNulSeparated(
          await io.git(
            [
              'diff',
              '--name-only',
              '-z',
              '--no-renames',
              `--diff-filter=${filter}`,
              stashBase.trim(),
              commit
            ],
            sourcePath
          )
        )
      : []
  const [stashAddedPaths, stashDeletedPaths, indexDeletedPaths] = await Promise.all([
    readStashPaths('A', stashCommit),
    readStashPaths('D', stashCommit),
    readStashPaths('D', `${stashCommit}^2`)
  ])
  const deletedByStash = new Set(stashDeletedPaths)
  // Stash records the working copy of a tracked file left on disk by git rm --cached.
  const removedFromIndex = new Set(indexDeletedPaths.filter((path) => !deletedByStash.has(path)))
  const untrackedToCopy = untracked.filter((path) => !removedFromIndex.has(path))
  // The clean target still has these tracked baseline files until the stash removes them.
  const candidatePaths = [...stashAddedPaths, ...untrackedToCopy]
  const collisionPaths = candidatePaths.filter((relativePath) => !deletedByStash.has(relativePath))
  const symlinkedAncestors = await Promise.all(
    candidatePaths.map((relativePath) => io.findSymlinkedAncestor(targetPath, relativePath))
  )
  const behindSymlinkIndex = symlinkedAncestors.findIndex((ancestor) => ancestor !== null)
  if (behindSymlinkIndex !== -1) {
    return {
      ok: false,
      reason: 'target_dirty',
      detail: `A carried path is behind a symlinked folder: ${candidatePaths[behindSymlinkIndex]}`
    }
  }
  // On a case-insensitive disk the stash misses the old name of a case-only rename; the index has it.
  const replacedPaths = new Set([...deletedByStash, ...removedFromIndex])
  const collisions = await Promise.all(
    collisionPaths.map((relativePath) => io.isOccupied(targetPath, relativePath, replacedPaths))
  )
  const collisionIndex = collisions.indexOf(true)
  if (collisionIndex !== -1) {
    return { ok: false, reason: 'target_dirty', detail: collisionPaths[collisionIndex] }
  }
  const nestedEntries = untrackedEntries.filter(isNestedRepositoryEntry)
  const [changedSubmodules, standaloneRepositories] = await Promise.all([
    readChangedSubmodules(io, sourcePath),
    Promise.all(nestedEntries.map((entry) => io.isStandaloneRepository(sourcePath, entry)))
  ])
  const untrackedPaths = new Set(untracked)
  const omitted = [
    ...changedSubmodules,
    ...nestedEntries.filter((_, index) => standaloneRepositories[index]),
    // Removed only from the index, by git rm --cached or a case-only rename: the child still tracks it.
    ...[...removedFromIndex].filter((path) => !untrackedPaths.has(path))
  ]
  // Stash records these too, but an ignored file must not reach the child, where it is tracked.
  const ignoredEdits = await io.findIgnored(sourcePath, [...removedFromIndex])
  // Only Git can replace the old name of a case-only rename, which is still on disk.
  const renamedInPlace =
    removedFromIndex.size > 0
      ? await filterAsync(
          stashAddedPaths,
          async (path) =>
            (await io.isOccupied(targetPath, path, deletedByStash)) &&
            !(await io.isOccupied(targetPath, path, replacedPaths))
        )
      : []
  // Applying a stash replaces ignored files without asking, so it must not create any.
  const leftToStash = new Set(renamedInPlace)
  const addedPaths = stashAddedPaths.filter((path) => !leftToStash.has(path))
  const keptOut = [...ignoredEdits, ...addedPaths]
  if (keptOut.length > 0) {
    stashCommit = await keepOutOfSnapshot(
      io.git,
      targetPath,
      stashCommit,
      targetHead.trim(),
      keptOut,
      renamedInPlace.length === 0
    )
  }
  const submodules = new Set(changedSubmodules)
  const addedFiles = addedPaths.filter((path) => !submodules.has(path))
  const [stillAtTargetHead, stillClean] = await Promise.all([
    io.git(['rev-parse', 'HEAD'], targetPath),
    readTargetStatus(io, targetPath, targetLinks)
  ])
  if (stillAtTargetHead.trim() !== targetHead.trim() || stillClean !== '') {
    return { ok: false, reason: 'target_dirty' }
  }
  let mayHaveWritten = false
  let untrackedCopied = 0
  // Files can grow after the size check above.
  let remainingBytes = CARRY_MAX_UNTRACKED_BYTES
  try {
    if (stashCommit) {
      mayHaveWritten = true
      // Why: stash.index=true would leave these changes staged in the child.
      await io.git(['-c', 'stash.index=false', 'stash', 'apply', stashCommit], targetPath)
      await runForPaths(io.git, targetPath, ['reset', '-q', targetHead.trim()], renamedInPlace)
    }
    for (const relativePath of addedFiles) {
      await io.copyEntry(sourcePath, targetPath, relativePath, Number.POSITIVE_INFINITY)
    }
    for (const relativePath of untrackedToCopy) {
      try {
        const copied = await io.copyEntry(sourcePath, targetPath, relativePath, remainingBytes)
        if (copied === null) {
          continue
        }
        remainingBytes -= copied
      } catch (error) {
        mayHaveWritten ||= !isCopyFailureWithoutWrite(error)
        throw error
      }
      mayHaveWritten = true
      untrackedCopied += 1
    }
  } catch (error) {
    // Leave the child intact. Restoring a carried path could erase an edit made during the copy.
    return {
      ok: false,
      reason: mayHaveWritten ? 'partially_applied' : 'apply_failed',
      detail: failureDetail(error)
    }
  }
  return {
    ok: true,
    trackedChanges: stashCommit.length > 0,
    untrackedCopied,
    ...(omitted.length > 0 ? { omitted } : {})
  }
}
