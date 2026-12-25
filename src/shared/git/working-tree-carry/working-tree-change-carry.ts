import { errorMessage } from '../../errors/error-message'
import { readGitCommandFailureStderr } from '../commands/git-command-failure-text'
import { sliceAtCodeUnitLimit } from '../../text/surrogate-safe-text-slice'

export const CARRY_MAX_UNTRACKED_FILES = 2000
export const CARRY_MAX_UNTRACKED_BYTES = 200 * 1024 * 1024
const CARRY_DETAIL_MAX_LENGTH = 500

// Why: the io refuses to follow a symlinked parent folder; tagged so the carry knows nothing was written.
export const CARRY_SYMLINKED_ANCESTOR_CODE = 'CARRY_SYMLINKED_ANCESTOR'

export type WorkingTreeCarryGit = (args: string[], cwd: string) => Promise<string>

export type WorkingTreeCarryIo = {
  git: WorkingTreeCarryGit
  /** Relative paths of the links Orca placed in this worktree. */
  findSharedLinks: (root: string) => Promise<readonly string[]>
  /** Entries that no longer exist count as zero. */
  sumEntrySizes: (root: string, relativePaths: readonly string[]) => Promise<number>
  /** Resolves to false, writing nothing, when the source entry no longer exists. */
  copyEntry: (fromRoot: string, toRoot: string, relativePath: string) => Promise<boolean>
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

export type WorkingTreeCarryFailureReason =
  | 'base_mismatch'
  | 'target_dirty'
  | 'too_large'
  | 'source_snapshot_failed'
  | 'worktree_unavailable'
  | 'apply_failed'
  | 'partially_applied'

export type WorkingTreeCarryResult =
  /** `omitted`: changed paths this copy cannot carry, such as submodules and nested repositories. */
  | { ok: true; trackedChanges: boolean; untrackedCopied: number; omitted?: string[] }
  | { ok: false; reason: WorkingTreeCarryFailureReason; detail?: string }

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
): Promise<void> {
  for (let offset = 0; offset < paths.length; offset += 64) {
    await git(['--literal-pathspecs', ...command, '--', ...paths.slice(offset, offset + 64)], root)
  }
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
    // Why: old Git needs a committer identity for the temporary stash commit; -c crosses WSL where env doesn't.
    stashCommit = (
      await io.git(
        ['-c', 'user.name=Orca', '-c', 'user.email=orca@localhost', 'stash', 'create'],
        sourcePath
      )
    ).trim()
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
  const [stillAtTargetHead, stillClean] = await Promise.all([
    io.git(['rev-parse', 'HEAD'], targetPath),
    readTargetStatus(io, targetPath, targetLinks)
  ])
  if (stillAtTargetHead.trim() !== targetHead.trim() || stillClean !== '') {
    return { ok: false, reason: 'target_dirty' }
  }
  let mayHaveWritten = false
  let untrackedCopied = 0
  try {
    if (stashCommit) {
      mayHaveWritten = true
      // Why: stash.index=true would leave these changes staged in the child.
      await io.git(['-c', 'stash.index=false', 'stash', 'apply', stashCommit], targetPath)
      await runForPaths(io.git, targetPath, ['reset', '-q', targetHead.trim()], stashAddedPaths)
    }
    for (const relativePath of untrackedToCopy) {
      try {
        if (!(await io.copyEntry(sourcePath, targetPath, relativePath))) {
          continue
        }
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

const CARRY_FAILURE_REASONS: ReadonlySet<string> = new Set<WorkingTreeCarryFailureReason>([
  'base_mismatch',
  'target_dirty',
  'too_large',
  'source_snapshot_failed',
  'worktree_unavailable',
  'apply_failed',
  'partially_applied'
])

function isCarryFailureReason(value: unknown): value is WorkingTreeCarryFailureReason {
  return typeof value === 'string' && CARRY_FAILURE_REASONS.has(value)
}

// A malformed receipt cannot prove whether the host wrote changes.
export function normalizeWorkingTreeCarryResult(raw: unknown): WorkingTreeCarryResult | null {
  if (typeof raw === 'object' && raw !== null) {
    const record: Record<string, unknown> = { ...raw }
    if (
      record.ok === true &&
      typeof record.trackedChanges === 'boolean' &&
      typeof record.untrackedCopied === 'number' &&
      Number.isSafeInteger(record.untrackedCopied) &&
      record.untrackedCopied >= 0
    ) {
      const omitted = Array.isArray(record.omitted)
        ? record.omitted.filter((path): path is string => typeof path === 'string')
        : []
      return {
        ok: true,
        trackedChanges: record.trackedChanges,
        untrackedCopied: record.untrackedCopied,
        ...(omitted.length > 0 ? { omitted } : {})
      }
    }
    if (record.ok === false && isCarryFailureReason(record.reason)) {
      return {
        ok: false,
        reason: record.reason,
        ...(typeof record.detail === 'string' ? { detail: record.detail } : {})
      }
    }
  }
  return null
}
