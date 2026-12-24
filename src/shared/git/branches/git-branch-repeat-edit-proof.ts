import type { GitCapabilityCache } from '../commands/git-capability-cache'
import { getGitErrorText } from '../commands/git-error-text'
import type { GitBranchCleanupExec } from './git-branch-cleanup'

// One merge can take half a second in a large repository; past this many the branch is kept.
const MAX_REPEAT_MERGES = 12
const MAX_PROOF_CHARS = 512 * 1024
const MAX_BRANCH_COMMITS = 200

type BranchCommit = { parents: string[]; files: string[] }

/** Every commit in `targetOid..branchOid`, children first. */
async function readBranchCommits(
  runGit: GitBranchCleanupExec,
  targetOid: string,
  branchOid: string
): Promise<Map<string, BranchCommit>> {
  const { stdout } = await runGit([
    'log',
    '--topo-order',
    `--max-count=${MAX_BRANCH_COMMITS + 1}`,
    '--no-show-signature',
    // Replaying clean merges would count edits imported from the target as branch edits.
    '--diff-merges=remerge',
    '--format=%x00%H %P',
    '--name-only',
    '--no-renames',
    '--ignore-submodules=none',
    `${targetOid}..${branchOid}`
  ])
  const commits = new Map<string, BranchCommit>()
  if (stdout.length > MAX_PROOF_CHARS || stdout.includes('\uFFFD')) {
    return commits
  }
  for (const entry of stdout.split('\0').slice(1)) {
    const [header, ...files] = entry.split(/\r?\n/)
    const [oid, ...parents] = header.trim().split(' ')
    if (parents.length > 2 || commits.has(oid)) {
      return new Map()
    }
    commits.set(oid, { parents, files: files.filter(Boolean) })
  }
  return commits
}

/** Maps each commit to the last one built on it before the branch next merged its target. */
function findRunEnds(commits: Map<string, BranchCommit>): Map<string, string> {
  const runEnds = new Map<string, string>()
  for (const [oid, { parents }] of commits) {
    const mergesTarget = parents.length > 1 && parents.some((parent) => !commits.has(parent))
    const runEnd = runEnds.get(oid) ?? oid
    runEnds.set(oid, runEnd)
    for (const parent of parents) {
      if (!runEnds.has(parent)) {
        runEnds.set(parent, mergesTarget ? parent : runEnd)
      }
    }
  }
  return runEnds
}

/** Per edit that could undo landed work, its `merge-tree --stdin` lines: up to the tip first. */
async function listRepeatEditMerges(
  runGit: GitBranchCleanupExec,
  targetOid: string,
  branchOid: string
): Promise<string[][] | null> {
  const commits = await readBranchCommits(runGit, targetOid, branchOid)
  if (!commits.size || commits.size > MAX_BRANCH_COMMITS) {
    return null
  }
  const runEnds = findRunEnds(commits)
  const changedFiles = new Set<string>()
  const repeatEdits: { files: string[]; merges: string[] }[] = []
  for (const [oid, { parents, files }] of [...commits].toReversed()) {
    const repeated = files.filter((file) => changedFiles.has(file))
    if (repeated.length > 0) {
      // Why also the run's end: up to the tip, target work merged later can conflict.
      const ends = new Set([branchOid, runEnds.get(oid) ?? branchOid])
      const merges = Array.from(ends, (end) => `${parents[0]} -- ${targetOid} ${end}`)
      repeatEdits.push({ files: repeated, merges })
    }
    files.forEach((file) => changedFiles.add(file))
  }
  if (repeatEdits.length === 0) {
    return []
  }
  const { stdout } = await runGit([
    'diff-tree',
    '-r',
    '--name-only',
    '--no-renames',
    '--ignore-submodules=none',
    targetOid,
    branchOid
  ])
  if (stdout.length > MAX_PROOF_CHARS || stdout.includes('\uFFFD')) {
    return null
  }
  const differingFiles = new Set(stdout.split(/\r?\n/))
  return repeatEdits
    .filter(({ files }) => files.some((file) => differingFiles.has(file)))
    .map(({ merges }) => merges)
}

// An undo can vanish from the net patch. Merging from just before it makes the undo visible.
export async function repeatEditsLanded(
  runGit: GitBranchCleanupExec,
  targetOid: string,
  branchOid: string,
  capabilities: GitCapabilityCache
): Promise<boolean> {
  try {
    const edits = await listRepeatEditMerges(runGit, targetOid, branchOid)
    if (!edits || edits.length > MAX_REPEAT_MERGES) {
      return false
    }
    if (!edits.length) {
      return true
    }
    // Compare each result with the same clean, unchanged tree, in one Git process.
    const merges = [...new Set([`${targetOid} -- ${targetOid} ${targetOid}`, ...edits.flat()])]
    if (merges.length > MAX_REPEAT_MERGES + 1) {
      return false
    }
    const stdout = await capabilities.runWithFallback<string | null>(
      'merge-tree-stdin-base',
      async () =>
        (
          await runGit(['merge-tree', '--write-tree', '--stdin', '--no-messages'], {
            stdin: `${merges.join('\n')}\n`,
            discardWrittenObjects: true
          })
        ).stdout,
      () => Promise.resolve(null),
      (error) => /malformed input line|unknown option .{0,3}stdin/i.test(getGitErrorText(error))
    )
    if (!stdout || stdout.length > MAX_PROOF_CHARS) {
      return false
    }
    const results = stdout.split(/(?<=\0\0)/)
    if (results.length !== merges.length || !results[0]?.startsWith('1')) {
      return false
    }
    const printed = new Map(merges.map((merge, at) => [merge, results[at]]))
    return edits.every((choices) => choices.some((merge) => printed.get(merge) === results[0]))
  } catch {
    // Older Git lacks batched merges with explicit bases. Keep the branch unless another proof succeeds.
    return false
  }
}
