import type { GitCapabilityCache } from '../commands/git-capability-cache'
import { getGitErrorText } from '../commands/git-error-text'
import type { GitBranchCleanupExec } from './git-branch-cleanup'
import { readTextMergeDriverArgs } from './git-text-merge-drivers'

// One merge can take half a second in a large repository; past this many the branch is kept.
const MAX_REPEAT_MERGES = 12
const MAX_PROOF_CHARS = 512 * 1024
const MAX_BRANCH_COMMITS = 200

type BranchCommit = { parents: string[]; files: string[] }
type BranchHistory = { commits: Map<string, BranchCommit>; mergeCount: number }

/** Every commit in `targetOid..branchOid`, children first; null when unreadable or too many. */
async function readBranchCommits(
  runGit: GitBranchCleanupExec,
  targetOid: string,
  branchOid: string,
  mergeDiffs: 'off' | 'remerge'
): Promise<Map<string, BranchCommit> | null> {
  let stdout: string
  try {
    ;({ stdout } = await runGit(
      [
        'log',
        '--topo-order',
        `--max-count=${MAX_BRANCH_COMMITS + 1}`,
        '--no-show-signature',
        `--diff-merges=${mergeDiffs}`,
        '--format=%x00%H %P',
        '--name-only',
        '--no-relative',
        '--no-renames',
        '--ignore-submodules=none',
        `${targetOid}..${branchOid}`
      ],
      // Also keeps the read offline: a partial clone could otherwise fetch each commit's trees.
      { discardWrittenObjects: true }
    ))
  } catch {
    return null
  }
  if (stdout.length > MAX_PROOF_CHARS || stdout.includes('\uFFFD')) {
    return null
  }
  const commits = new Map<string, BranchCommit>()
  for (const entry of stdout.split('\0').slice(1)) {
    const [header, ...files] = entry.split(/\r?\n/)
    const [oid, ...parents] = header.trim().split(' ')
    if (!parents.length || parents.length > 2 || commits.has(oid)) {
      return null
    }
    commits.set(oid, { parents, files: files.filter(Boolean) })
  }
  return commits.size > 0 && commits.size <= MAX_BRANCH_COMMITS ? commits : null
}

/** One read lists the edits and counts the merges, whose own edits it leaves out. */
export async function readBranchHistory(
  runGit: GitBranchCleanupExec,
  targetOid: string,
  branchOid: string
): Promise<BranchHistory | null> {
  const commits = await readBranchCommits(runGit, targetOid, branchOid, 'off')
  return (
    commits && {
      commits,
      mergeCount: [...commits.values()].filter(({ parents }) => parents.length > 1).length
    }
  )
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
  branchOid: string,
  commits: Map<string, BranchCommit>
): Promise<string[][]> {
  const runEnds = findRunEnds(commits)
  const changedFiles = new Set<string>()
  const merged = new Set<string>()
  const repeatEdits: { files: string[]; merges: string[] }[] = []
  for (const [oid, { parents, files }] of [...commits].toReversed()) {
    // A clean merge can carry earlier edits onto a path renamed upstream.
    if (parents.length > 1 || merged.has(parents[0])) {
      merged.add(oid)
    }
    const repeated = merged.has(oid) ? files : files.filter((file) => changedFiles.has(file))
    if (repeated.length > 0) {
      // Why also the run's end: up to the tip, target work merged later can conflict.
      const ends = new Set([branchOid, runEnds.get(oid) ?? branchOid])
      // A manual resolution can undo either parent.
      for (const parent of parents) {
        const merges = Array.from(ends, (end) => `${parent} -- ${targetOid} ${end}`)
        repeatEdits.push({ files: repeated, merges })
      }
    }
    files.forEach((file) => changedFiles.add(file))
  }
  if (repeatEdits.length === 0) {
    return []
  }
  // Limit target drift to repeated paths when Git printed them literally and they fit Windows argv.
  const paths = [...new Set(repeatEdits.flatMap(({ files }) => files))]
  const scope =
    paths.length <= 64 &&
    paths.join('').length <= 4096 &&
    paths.every((path) => !path.startsWith('"'))
  const { stdout } = await runGit([
    'diff-tree',
    '-r',
    '--name-only',
    '--no-renames',
    '--ignore-submodules=none',
    '--no-relative',
    targetOid,
    branchOid,
    '--',
    ...(scope ? paths.map((path) => `:(top,literal)${path}`) : [])
  ])
  if (stdout.length > MAX_PROOF_CHARS || stdout.includes('\uFFFD')) {
    return repeatEdits.map(({ merges }) => merges)
  }
  const differingFiles = new Set(stdout.split(/\r?\n/))
  return repeatEdits
    .filter(({ files }) => files.some((file) => differingFiles.has(file)))
    .map(({ merges }) => merges)
}

type RepeatEditCheck = {
  runGit: GitBranchCleanupExec
  targetOid: string
  branchOid: string
  capabilities: GitCapabilityCache
  mergeCount: number
  history?: BranchHistory
}

// An undo can vanish from the net patch. Merging from just before it makes the undo visible.
export async function repeatEditsLanded({
  runGit,
  targetOid,
  branchOid,
  capabilities,
  mergeCount,
  history
}: RepeatEditCheck): Promise<boolean> {
  // --diff-merges=remerge also replays each branch-only merge.
  const budget = Math.max(0, MAX_REPEAT_MERGES - mergeCount)
  const commits =
    history && mergeCount === 0
      ? history.commits
      : // Replaying clean merges would count edits imported from the target as branch edits.
        await readBranchCommits(runGit, targetOid, branchOid, 'remerge')
  if (!commits) {
    return false
  }
  try {
    const edits = await listRepeatEditMerges(runGit, targetOid, branchOid, commits)
    if (edits.length > budget) {
      return false
    }
    if (!edits.length) {
      return true
    }
    // Compare each result with the same clean, unchanged tree, in one Git process.
    const proofs = new Set(edits.flat())
    const choices = proofs.size <= budget ? proofs : new Set(edits.map(([tip]) => tip))
    const args = [
      ...(await readTextMergeDriverArgs(runGit)),
      'merge-tree',
      '--write-tree',
      '--stdin',
      '--no-messages'
    ]
    const objectId = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/
    const targetTree = (await runGit(['rev-parse', `${targetOid}^{tree}`])).stdout
      .trim()
      .split(/\r?\n/, 1)[0]
    if (!objectId.test(targetTree)) {
      return false
    }
    const replayTreeFrom = (stdout: string): string | null => {
      const [status, tree] = stdout.split('\0')
      return status === '1' && tree && objectId.test(tree) ? tree : null
    }
    const readChoiceTree = async (merge: string): Promise<string | null> => {
      try {
        return replayTreeFrom(
          (await runGit(args, { stdin: `${merge}\n`, discardWrittenObjects: true })).stdout
        )
      } catch {
        return null
      }
    }
    const merges = [`${targetOid} -- ${targetOid} ${targetOid}`, ...choices]
    try {
      const stdout = await capabilities.runWithFallback<string | null>(
        'merge-tree-stdin-base',
        async () =>
          (await runGit(args, { stdin: `${merges.join('\n')}\n`, discardWrittenObjects: true }))
            .stdout,
        () => Promise.resolve(null),
        (error) => /malformed input line|unknown option .{0,3}stdin/i.test(getGitErrorText(error))
      )
      if (stdout && stdout.length <= MAX_PROOF_CHARS) {
        const results = stdout.split(/(?<=\0\0)/).filter(Boolean)
        if (results.length === merges.length && results[0]?.startsWith('1\0')) {
          const printed = new Map(merges.map((merge, at) => [merge, replayTreeFrom(results[at] ?? '')]))
          return edits.every((choices) => choices.some((merge) => printed.get(merge) === targetTree))
        }
      }
    } catch {
      // A conflicted replay exits non-zero without stdout on some Git versions.
    }
    const cache = new Map<string, string | null>()
    for (const choices of edits) {
      let matched = false
      for (const merge of choices) {
        if (!cache.has(merge)) {
          cache.set(merge, await readChoiceTree(merge))
        }
        if (cache.get(merge) === targetTree) {
          matched = true
          break
        }
      }
      if (!matched) {
        return false
      }
    }
    return true
  } catch {
    return false
  }
}
