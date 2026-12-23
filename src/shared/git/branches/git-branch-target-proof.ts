import type { GitCapabilityCache } from '../commands/git-capability-cache'
import type { GitBranchCleanupExec } from './git-branch-cleanup'
import {
  readBranchTreeChanges,
  readParentsOfNoOpMerge,
  readParentsOfNoOpMergeIntoTarget
} from './git-branch-tree-proof'
import { branchOnlyCommitsLandExactly } from './git-branch-exact-commit-diffs'
import { readRepeatEditsVerdict, type RepeatEditsVerdict } from './git-branch-repeat-edit-proof'
import { readOptionalGitRawStdout, readOptionalGitStdout } from './git-optional-stdout'

const SQUASH_PATCH_SCAN_LIMIT = 200

/** Null when Git could not count them. */
async function countBranchOnlyMergeCommits(
  runGit: GitBranchCleanupExec,
  targetOid: string,
  branchRef: string
): Promise<number | null> {
  const stdout = await readOptionalGitStdout(runGit, [
    'rev-list',
    '--right-only',
    '--merges',
    '--count',
    `${targetOid}...${branchRef}`
  ])
  return stdout !== null && /^\d+$/.test(stdout) ? Number(stdout) : null
}

function parsePatchId(stdout: string | null): string | null {
  const line = stdout
    ?.split(/\r?\n/)
    .map((candidate) => candidate.trim())
    .find(Boolean)
  const patchId = line?.split(/\s+/)[0]
  return patchId || null
}

async function computeStablePatchId(
  runGit: GitBranchCleanupExec,
  patchText: string | null
): Promise<string | null> {
  if (!patchText) {
    return null
  }
  return parsePatchId(
    await readOptionalGitStdout(runGit, ['patch-id', '--stable'], { stdin: patchText })
  )
}

function sortedFileSet(lines: string[]): string {
  return lines
    .map((line) => line.trim())
    .filter(Boolean)
    .sort()
    .join('\n')
}

/** Patch IDs hash file names, so only commits touching exactly the branch's files can match; null past the scan limit. */
async function listSquashCandidateCommits(
  runGit: GitBranchCleanupExec,
  targetOid: string,
  mergeBase: string,
  branchChangedFiles: string
): Promise<string[] | null> {
  const listing = await readOptionalGitStdout(runGit, [
    'log',
    '--no-show-signature',
    '--format=%x00%H %P',
    '--name-only',
    '--no-renames',
    '--ancestry-path',
    `--max-count=${SQUASH_PATCH_SCAN_LIMIT + 1}`,
    `${mergeBase}..${targetOid}`
  ])
  const entries = listing?.split('\0').filter((entry) => entry.trim()) ?? []
  if (entries.length === 0 || entries.length > SQUASH_PATCH_SCAN_LIMIT) {
    return null
  }
  const branchFiles = sortedFileSet(branchChangedFiles.split(/\r?\n/))
  return entries.flatMap((entry) => {
    const [header = '', ...files] = entry.split(/\r?\n/)
    const [commitOid, ...parents] = header.trim().split(' ')
    // `log` lists no files for merges, so they stay candidates.
    return commitOid && (parents.length > 1 || sortedFileSet(files) === branchFiles)
      ? [commitOid]
      : []
  })
}

function isCaptureOverflowError(error: unknown): boolean {
  if (!error || typeof error !== 'object') {
    return false
  }
  if (
    ('code' in error && error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') ||
    ('outputTruncated' in error && error.outputTruncated === true)
  ) {
    return true
  }
  return (
    'message' in error &&
    typeof error.message === 'string' &&
    /maxBuffer|output truncated/i.test(error.message)
  )
}

async function candidateBatchMatchesPatchId(
  runGit: GitBranchCleanupExec,
  commits: readonly string[],
  branchPatchId: string,
  branchRef: string,
  capabilities: GitCapabilityCache
): Promise<boolean> {
  if (commits.length === 0) {
    return false
  }
  let candidatePatches: string
  try {
    const { stdout } = await runGit(
      [
        'log',
        '--no-walk=unsorted',
        '--no-show-signature',
        '--no-ext-diff',
        '--no-textconv',
        '--no-color',
        '--cc',
        '-p',
        '--format=commit %H',
        '--stdin'
      ],
      { stdin: `${commits.join('\n')}\n` }
    )
    candidatePatches = stdout
  } catch (error) {
    if (!isCaptureOverflowError(error) || commits.length <= 1) {
      return false
    }
    // Split on capture overflow so large combined patches still respect the per-commit buffer budget.
    const mid = Math.ceil(commits.length / 2)
    return (
      (await candidateBatchMatchesPatchId(
        runGit,
        commits.slice(0, mid),
        branchPatchId,
        branchRef,
        capabilities
      )) ||
      (await candidateBatchMatchesPatchId(
        runGit,
        commits.slice(mid),
        branchPatchId,
        branchRef,
        capabilities
      ))
    )
  }
  if (!candidatePatches) {
    return false
  }
  const patchIdsOutput = await readOptionalGitStdout(runGit, ['patch-id', '--stable'], {
    stdin: candidatePatches
  })
  if (!patchIdsOutput) {
    return false
  }
  for (const line of patchIdsOutput.split(/\r?\n/)) {
    const [commitPatchId, commitOid] = line.trim().split(/\s+/)
    // Why: a matching patch-id identifies a possible squash commit, but the
    // tree merge proves the branch contributes no additional changes there.
    if (
      commitPatchId === branchPatchId &&
      commitOid &&
      (await readParentsOfNoOpMerge(runGit, commitOid, branchRef, capabilities))
    ) {
      return true
    }
  }
  return false
}

async function branchNetPatchMatchesTargetSquashCommit(
  runGit: GitBranchCleanupExec,
  targetOid: string,
  branchRef: string,
  mergeBase: string,
  capabilities: GitCapabilityCache
): Promise<boolean> {
  // Porcelain names, quoted the way the candidate `log --name-only` listing quotes them.
  const branchChangedFiles =
    (await readOptionalGitRawStdout(runGit, [
      'diff',
      '--name-only',
      '--no-renames',
      mergeBase,
      branchRef
    ])) ?? ''
  const commits = await listSquashCandidateCommits(runGit, targetOid, mergeBase, branchChangedFiles)
  if (!commits?.length) {
    return false
  }
  const branchPatchId = await computeStablePatchId(
    runGit,
    await readOptionalGitRawStdout(runGit, [
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--no-color',
      mergeBase,
      branchRef
    ])
  )
  if (!branchPatchId) {
    return false
  }

  return candidateBatchMatchesPatchId(runGit, commits, branchPatchId, branchRef, capabilities)
}

/** Whether `branchOid` adds no changes to `targetOid`; reads only objects, so the answer is fixed by the two OIDs. */
export async function branchLandsInTarget(
  runGit: GitBranchCleanupExec,
  branchOid: string,
  targetOid: string,
  capabilities: GitCapabilityCache
): Promise<boolean> {
  if (branchOid === targetOid) {
    return true
  }
  // Shallow/unrelated histories cannot support a merge proof; avoid the expensive tree walk.
  const mergeBases =
    (await readOptionalGitStdout(runGit, ['merge-base', '--all', targetOid, branchOid]))?.split(
      /\s+/
    ) ?? []
  const mergeBase = mergeBases[0]
  if (!mergeBase) {
    return false
  }
  if (mergeBases.includes(branchOid)) {
    return true
  }
  const branchChanges = await readBranchTreeChanges(runGit, mergeBase, branchOid)
  if (!branchChanges?.length) {
    // An unchanged tree does not prove empty or reverted commits were merged.
    try {
      await runGit(['merge-base', '--is-ancestor', branchOid, targetOid])
      return true
    } catch {
      return false
    }
  }
  const tipParents = await readParentsOfNoOpMergeIntoTarget(
    runGit,
    targetOid,
    branchOid,
    mergeBases,
    branchChanges ?? [],
    capabilities
  )
  const readRepeatEdits = () => readRepeatEditsVerdict(runGit, targetOid, branchOid, capabilities)
  let repeatEdits: RepeatEditsVerdict | undefined
  if (tipParents) {
    const hasOneCommit = tipParents.length === 1 && mergeBases.includes(tipParents[0])
    repeatEdits = hasOneCommit ? 'landed' : await readRepeatEdits()
    if (repeatEdits === 'landed') {
      return true
    }
  }
  const branchOnlyMerges = await countBranchOnlyMergeCommits(runGit, targetOid, branchOid)
  // Why: the commit proof below skips merges, so it may run only when Git says there are none.
  if (branchOnlyMerges === null) {
    return false
  }
  if (branchOnlyMerges > 0) {
    return (
      repeatEdits !== 'missing' &&
      (await branchNetPatchMatchesTargetSquashCommit(
        runGit,
        targetOid,
        branchOid,
        mergeBase,
        capabilities
      )) &&
      // Why: one landed commit can match what is left of the branch after it undid another.
      (repeatEdits ?? (await readRepeatEdits())) !== 'missing'
    )
  }
  return branchOnlyCommitsLandExactly(runGit, targetOid, branchOid)
}
