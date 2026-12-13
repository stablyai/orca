import type { GitCapabilityCache } from '../commands/git-capability-cache'
import type { GitBranchCleanupExec } from './git-branch-cleanup'
import {
  branchMergesIntoTargetWithoutTreeChanges,
  branchMergesWithoutTreeChanges,
  readBranchTreeChanges
} from './git-branch-tree-proof'

const PATCH_SCAN_LIMIT = 200

export async function readOptionalGitStdout(
  runGit: GitBranchCleanupExec,
  argv: string[],
  options?: { stdin?: string }
): Promise<string | null> {
  try {
    const { stdout } = await runGit(argv, options)
    return stdout.trim() || null
  } catch {
    return null
  }
}

async function readOptionalGitRawStdout(
  runGit: GitBranchCleanupExec,
  argv: string[]
): Promise<string | null> {
  try {
    const { stdout } = await runGit(argv)
    return stdout || null
  } catch {
    return null
  }
}

async function hasBranchOnlyMergeCommits(
  runGit: GitBranchCleanupExec,
  targetOid: string,
  branchRef: string
): Promise<boolean> {
  const stdout = await readOptionalGitStdout(runGit, [
    'rev-list',
    '--right-only',
    '--merges',
    '--count',
    `${targetOid}...${branchRef}`
  ])
  return Number(stdout ?? 0) > 0
}

async function branchOnlyCommitsArePatchEquivalent(
  runGit: GitBranchCleanupExec,
  targetOid: string,
  branchRef: string
): Promise<boolean> {
  const stdout = await readOptionalGitStdout(runGit, ['cherry', targetOid, branchRef])
  if (stdout === null) {
    return false
  }
  const lines = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
  return lines.every((line) => line.startsWith('-'))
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
    `--max-count=${PATCH_SCAN_LIMIT + 1}`,
    `${mergeBase}..${targetOid}`
  ])
  const entries = listing?.split('\0').filter((entry) => entry.trim()) ?? []
  if (entries.length === 0 || entries.length > PATCH_SCAN_LIMIT) {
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
    await readOptionalGitRawStdout(runGit, ['diff', mergeBase, branchRef])
  )
  if (!branchPatchId) {
    return false
  }

  for (const commitOid of commits) {
    const commitPatchId = await computeStablePatchId(
      runGit,
      await readOptionalGitRawStdout(runGit, [
        'show',
        '--no-show-signature',
        '--format=',
        commitOid
      ])
    )
    // Why: a matching patch-id identifies a possible squash commit, but the
    // tree merge proves the branch contributes no additional changes there.
    if (
      commitPatchId === branchPatchId &&
      (await branchMergesWithoutTreeChanges(runGit, commitOid, branchRef, capabilities))
    ) {
      return true
    }
  }
  return false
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
  if (
    await branchMergesIntoTargetWithoutTreeChanges(
      runGit,
      targetOid,
      branchOid,
      mergeBases,
      branchChanges ?? [],
      capabilities
    )
  ) {
    return true
  }
  if (await hasBranchOnlyMergeCommits(runGit, targetOid, branchOid)) {
    return branchNetPatchMatchesTargetSquashCommit(
      runGit,
      targetOid,
      branchOid,
      mergeBase,
      capabilities
    )
  }
  if (
    !(await branchOnlyCommitsArePatchEquivalent(runGit, targetOid, branchOid)) ||
    !capabilities.isKnownSupported('merge-tree-write-tree')
  ) {
    return false
  }

  // Git cherry ignores whitespace even in strings. Verify the tree at the latest matching target commit.
  const targetPatches = await readOptionalGitStdout(runGit, [
    'rev-list',
    '--left-only',
    '--cherry-mark',
    '--no-merges',
    '--topo-order',
    `--max-count=${PATCH_SCAN_LIMIT}`,
    `${targetOid}...${branchOid}`
  ])
  const candidate = targetPatches?.match(/^=([0-9a-f]{40}|[0-9a-f]{64})$/m)?.[1]
  if (!candidate || candidate === targetOid) {
    return false
  }
  return branchMergesWithoutTreeChanges(runGit, candidate, branchOid, capabilities)
}
