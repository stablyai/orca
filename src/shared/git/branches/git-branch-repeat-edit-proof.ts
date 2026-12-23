import type { GitCapabilityCache } from '../commands/git-capability-cache'
import type { GitBranchCleanupExec } from './git-branch-cleanup'
import { isUnsupportedMergeTreeMergeBaseError } from './git-merge-tree-capability'

// One merge can take half a second in a large repository; past this many the branch is kept.
const MAX_REPEAT_EDITS = 50

/** `unclear` when the merges that would tell conflict. */
export type RepeatEditsVerdict = 'landed' | 'missing' | 'unclear'

type BranchCommit = { parents: string[]; files: string[] }

/** Every commit in `targetOid..branchOid`, children first; merges list no files. */
async function readBranchCommits(
  runGit: GitBranchCleanupExec,
  targetOid: string,
  branchOid: string
): Promise<Map<string, BranchCommit>> {
  const { stdout } = await runGit([
    'log',
    '--topo-order',
    '--no-show-signature',
    '--format=%x00%H %P',
    '--name-only',
    '--no-renames',
    '--ignore-submodules=none',
    `${targetOid}..${branchOid}`
  ])
  const commits = new Map<string, BranchCommit>()
  for (const entry of stdout.split('\0').slice(1)) {
    const [header, ...files] = entry.split(/\r?\n/)
    const [oid, ...parents] = header.trim().split(' ')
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
): Promise<string[][]> {
  const commits = await readBranchCommits(runGit, targetOid, branchOid)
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
  const differingFiles = new Set(stdout.split(/\r?\n/))
  return repeatEdits
    .filter(({ files }) => files.some((file) => differingFiles.has(file)))
    .map(({ merges }) => merges)
}

function judgeRepeatEdits(
  repeatEdits: string[][],
  printed: Map<string, string>,
  unchanged: string
): RepeatEditsVerdict {
  const open = repeatEdits.filter((merges) =>
    merges.every((merge) => printed.get(merge) !== unchanged)
  )
  if (open.length === 0) {
    return 'landed'
  }
  // A clean merge starts with 1, a conflicted one with 0.
  return open.some(([upToTip]) => printed.get(upToTip)?.startsWith('1')) ? 'missing' : 'unclear'
}

/** Why: an undo of landed work is no change from the merge base, only from the commit before it. */
export async function readRepeatEditsVerdict(
  runGit: GitBranchCleanupExec,
  targetOid: string,
  branchOid: string,
  capabilities: GitCapabilityCache
): Promise<RepeatEditsVerdict> {
  try {
    const repeatEdits = await listRepeatEditMerges(runGit, targetOid, branchOid)
    if (repeatEdits.length === 0) {
      return 'landed'
    }
    if (repeatEdits.length > MAX_REPEAT_EDITS) {
      return 'missing'
    }
    return await capabilities.runWithFallback<RepeatEditsVerdict>(
      'merge-tree-merge-base',
      async () => {
        // The target merged with itself prints what any merge that changes nothing prints.
        const merges = [`${targetOid} -- ${targetOid} ${targetOid}`, ...repeatEdits.flat()]
        const { stdout } = await runGit(
          ['merge-tree', '--write-tree', '--stdin', '--no-messages'],
          {
            stdin: `${merges.join('\n')}\n`,
            discardWrittenObjects: true
          }
        )
        const results = stdout.split(/(?<=\0\0)/)
        if (results.length !== merges.length) {
          return 'missing'
        }
        const printed = new Map(merges.map((merge, at) => [merge, results[at]]))
        return judgeRepeatEdits(repeatEdits, printed, results[0])
      },
      async () => 'missing',
      isUnsupportedMergeTreeMergeBaseError
    )
  } catch {
    return 'missing'
  }
}
