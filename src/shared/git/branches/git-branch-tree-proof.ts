import type { GitCapabilityCache } from '../commands/git-capability-cache'
import type { GitBranchCleanupExec } from './git-branch-cleanup'
import { isUnsupportedMergeTreeWriteTreeError } from './git-merge-tree-capability'
import { readOptionalGitStdout } from './git-optional-stdout'
import { readTextMergeDriverArgs } from './git-text-merge-drivers'

const RAW_DIFF_ENTRY = /^:(\d{6}) (\d{6}) ([0-9a-f]{40,64}) ([0-9a-f]{40,64}) ([A-Z])\d*$/
const LS_TREE_ENTRY = /^\d{6} (\w+) ([0-9a-f]{40,64})\t(.*)$/s
const GITLINK_MODE = '160000'
// One witness suffices; bounding pathspecs keeps the command line short on Windows.
const MAX_QUERIED_PATHS = 64
const MAX_QUERIED_PATH_CHARS = 4096

/** One `diff-tree --raw` row: `baseOid` is null for an added path. */
export type BranchTreeChange = {
  path: string
  status: string
  baseMode: string
  branchMode: string
  baseOid: string | null
  branchOid: string
}

/** Every path the branch changed since `mergeBase`; null when Git could not say. */
export async function readBranchTreeChanges(
  runGit: GitBranchCleanupExec,
  mergeBase: string,
  branchRef: string
): Promise<BranchTreeChange[] | null> {
  let stdout: string
  try {
    ;({ stdout } = await runGit([
      'diff-tree',
      '-r',
      '-z',
      '--raw',
      '--no-renames',
      '--no-abbrev',
      mergeBase,
      branchRef
    ]))
  } catch {
    return null
  }
  const fields = stdout.split('\0')
  const changes: BranchTreeChange[] = []
  for (let index = 0; index + 1 < fields.length; index += 2) {
    const match = RAW_DIFF_ENTRY.exec(fields[index])
    if (!match) {
      return null
    }
    const [, baseMode, branchMode, baseOid, branchOid, status] = match
    const path = fields[index + 1]
    changes.push({
      path,
      status,
      baseMode,
      branchMode,
      baseOid: status === 'A' ? null : baseOid,
      branchOid
    })
  }
  return changes
}

/** Changes whose presence in the target a tree lookup can decide; mode-only edits could merge cleanly. */
function witnessCandidates(changes: BranchTreeChange[]): BranchTreeChange[] {
  const candidates: BranchTreeChange[] = []
  let chars = 0
  for (const change of changes) {
    const { path, status, baseMode, branchMode, baseOid, branchOid } = change
    if (
      baseMode === GITLINK_MODE ||
      branchMode === GITLINK_MODE ||
      path.length === 0 ||
      // ls-tree reads a leading ':' as pathspec magic, so `:foo` would answer for `foo`.
      path.startsWith(':') ||
      path.includes('\uFFFD') ||
      !(status === 'A' || ('DMT'.includes(status) && baseOid !== branchOid))
    ) {
      continue
    }
    chars += path.length + 1
    if (candidates.length >= MAX_QUERIED_PATHS || chars > MAX_QUERIED_PATH_CHARS) {
      break
    }
    candidates.push(change)
  }
  return candidates
}

function parentPath(path: string): string | null {
  const slash = path.lastIndexOf('/')
  return slash === -1 ? null : path.slice(0, slash)
}

/** Why: with one merge base, a target path still at its base blob, or an added file missing beside an intact directory, keeps the branch side in the merge. */
async function targetLacksBranchChange(
  runGit: GitBranchCleanupExec,
  targetOid: string,
  changes: BranchTreeChange[]
): Promise<boolean> {
  const candidates = witnessCandidates(changes)
  if (candidates.length === 0) {
    return false
  }
  // Tree-only: blob reads would lazily fetch each missing object in a partial clone.
  let stdout: string
  try {
    ;({ stdout } = await runGit([
      'ls-tree',
      '-z',
      '-t',
      '--full-tree',
      targetOid,
      '--',
      ...candidates.map(({ path }) => path)
    ]))
  } catch {
    return false
  }
  const entries = new Map<string, { type: string; oid: string }>()
  for (const record of stdout.split('\0')) {
    const match = LS_TREE_ENTRY.exec(record)
    if (match) {
      entries.set(match[3], { type: match[1], oid: match[2] })
    }
  }
  return candidates.some(({ path, baseOid }) => {
    if (baseOid !== null) {
      return entries.get(path)?.oid === baseOid
    }
    const parent = parentPath(path)
    // -t lists each tree on the way to a pathspec, so an existing parent directory appears.
    return !entries.has(path) && (parent === null || entries.get(parent)?.type === 'tree')
  })
}

/** `merge-tree --write-tree` exits 1 on a conflict after printing the merged tree's ID first. */
export function printedMergedTreeId(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('stdout' in error)) {
    return false
  }
  const firstLine = typeof error.stdout === 'string' ? error.stdout.split('\n', 1)[0].trim() : ''
  return /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(firstLine)
}

/** The branch tip's parents when merging the branch leaves the target as it is; null otherwise. */
export async function readParentsOfNoOpMerge(
  runGit: GitBranchCleanupExec,
  targetOid: string,
  branchRef: string,
  capabilities: GitCapabilityCache
): Promise<string[] | null> {
  const readMergedTree = async (): Promise<string | null> => {
    try {
      return await capabilities.runWithFallback(
        'merge-tree-write-tree',
        async () => {
          const args = [
            ...(await readTextMergeDriverArgs(runGit)),
            'merge-tree',
            '--write-tree',
            targetOid,
            branchRef
          ]
          // Why only once supported: an old Git still gets the folder, and Git < 2.35 can't prune a leftover.
          const discardWrittenObjects = capabilities.isKnownSupported('merge-tree-write-tree')
          try {
            return (await runGit(args, { discardWrittenObjects })).stdout.trim() || null
          } catch (error) {
            // Why: a conflict still proves --write-tree ran; returning lets the cache record it.
            if (printedMergedTreeId(error)) {
              return null
            }
            throw error
          }
        },
        async () => null,
        isUnsupportedMergeTreeWriteTreeError
      )
    } catch {
      return null
    }
  }
  const mergedTree = await readMergedTree()
  if (!mergedTree) {
    return null
  }
  const oids = await readOptionalGitStdout(runGit, [
    'rev-parse',
    `${targetOid}^{tree}`,
    `${branchRef}^@`
  ])
  const [targetTree, ...branchParents] = oids?.split(/\s+/) ?? []
  return mergedTree.split(/\r?\n/)[0] === targetTree ? branchParents : null
}

type NoOpMergeCheck = {
  runGit: GitBranchCleanupExec
  targetOid: string
  branchRef: string
  mergeBases: string[]
  branchChanges: BranchTreeChange[]
  capabilities: GitCapabilityCache
}

/** Skips that merge when the single merge base already shows a branch change missing. */
export async function readParentsOfNoOpMergeIntoTarget({
  runGit,
  targetOid,
  branchRef,
  mergeBases,
  branchChanges,
  capabilities
}: NoOpMergeCheck): Promise<string[] | null> {
  if (
    mergeBases.length === 1 &&
    // Why only once supported: an old Git answers null below without a process, so the tree read would only add one.
    capabilities.isKnownSupported('merge-tree-write-tree') &&
    (await targetLacksBranchChange(runGit, targetOid, branchChanges))
  ) {
    return null
  }
  return readParentsOfNoOpMerge(runGit, targetOid, branchRef, capabilities)
}
