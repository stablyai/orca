import { yieldToEventLoop } from '../../concurrency/event-loop-yield'
import type { GitBranchCleanupExec } from './git-branch-cleanup'
import { readOptionalGitRawStdout, readOptionalGitStdout } from './git-optional-stdout'

export type ExactCommitDiffExecOptions = {
  stdin?: string
  encoding?: 'latin1'
}

export type ExactCommitDiffExec = (
  argv: string[],
  options?: ExactCommitDiffExecOptions
) => Promise<{ stdout: string }>

// Anchor on LF (not `/m`, which also treats bare CR as a line terminator and could split mid-line).
const COMMIT_HEADER_LINE = /(?<=^|\n)commit ([0-9a-f]{40}|[0-9a-f]{64})(?=\n|$)/g
const HUNK_HEADER_OR_BLANK_LINE = /(?<=^|\n)(?:@@ [^\n]*|)\n/g
// Why: patch-id skips `\ No newline` markers; after a context line one only says both sides lack it.
const NO_NEWLINE_MARKER_AFTER_CONTEXT = /(?<=^|\n)( [^\n]*)\n\\ [^\n]*/g
// Why: context stripped of whitespace as patch-id does, so diffs only match within one patch-id group.
// Lines with no whitespace after the marker are already stripped, so they skip the callback.
const CONTEXT_LINE_WITH_WHITESPACE = /(?<=^|\n) [^\t\r \n]*[\t\r ][^\n]*/g
// Git's isspace(): \s would also strip bytes such as latin1 0xA0 that patch-id keeps.
const PATCH_ID_WHITESPACE = /[\t\r ]+/g
// Why: `log -p` prints no content for binary files, so their blob IDs are the only proof of equality.
const TEXT_INDEX_LINE = /(?<=^|\n)index [^\n]*\n(?!Binary files )/g
// Why: a slice ends only before a +/- line, so no pattern above spans two slices.
const SLICE_END_BEFORE_CHANGED_LINE = /\n(?=[+-])/g
// Keeps each synchronous step on the main process to about a millisecond.
const NORMALIZE_SLICE_CHARS = 64 * 1024
const COMPARED_COMMITS_PER_SLICE = 1000

const DIFF_LOG_ARGS = [
  'log',
  '--no-walk=unsorted',
  '-p',
  '--root',
  '--no-merges',
  '--no-renames',
  '--no-color',
  '--no-ext-diff',
  '--no-textconv',
  '--no-show-signature',
  // Why: patch-id always diffs with these settings, so user diff config must not reshape the hunks.
  '--unified=3',
  '--inter-hunk-context=0',
  '--diff-algorithm=myers',
  '--no-indent-heuristic',
  '--format=commit %H',
  '--stdin'
]

function normalizeDiffSlice(slice: string): string {
  return slice
    .replace(NO_NEWLINE_MARKER_AFTER_CONTEXT, '$1')
    .replace(TEXT_INDEX_LINE, '')
    .replace(HUNK_HEADER_OR_BLANK_LINE, '')
    .replace(CONTEXT_LINE_WITH_WHITESPACE, (line) => ` ${line.replace(PATCH_ID_WHITESPACE, '')}`)
}

async function normalizeCommitDiff(diff: string): Promise<string> {
  const normalized: string[] = []
  for (let start = 0; start < diff.length;) {
    SLICE_END_BEFORE_CHANGED_LINE.lastIndex = start + NORMALIZE_SLICE_CHARS
    const sliceEnd = SLICE_END_BEFORE_CHANGED_LINE.exec(diff)
    const end = sliceEnd ? sliceEnd.index + 1 : diff.length
    normalized.push(normalizeDiffSlice(diff.slice(start, end)))
    start = end
    await yieldToEventLoop()
  }
  return normalized.join('')
}

// Why: Git's maxBuffer fits tens of thousands of tiny commits, too many to hash in one step.
async function yieldAfterEachSliceOfCommits(at: number): Promise<void> {
  if ((at + 1) % COMPARED_COMMITS_PER_SLICE === 0) {
    await yieldToEventLoop()
  }
}

async function readGitTrimmedStdout(
  runGit: ExactCommitDiffExec,
  argv: string[],
  swallowErrors: boolean
): Promise<string | null> {
  if (swallowErrors) {
    return readOptionalGitStdout(runGit, argv)
  }
  const { stdout } = await runGit(argv)
  return stdout.trim() || null
}

async function readGitRawStdout(
  runGit: ExactCommitDiffExec,
  argv: string[],
  options: ExactCommitDiffExecOptions,
  swallowErrors: boolean
): Promise<string | null> {
  if (swallowErrors) {
    return readOptionalGitRawStdout(runGit, argv, options)
  }
  const { stdout } = await runGit(argv, options)
  return stdout || null
}

/** Each listed commit's diff without hunk headers and context whitespace, keyed by commit OID. */
async function readNormalizedCommitDiffs(
  runGit: ExactCommitDiffExec,
  commitOids: string[],
  swallowErrors: boolean
): Promise<Map<string, string> | null> {
  // latin1 keeps one char per byte; UTF-8 decoding would collapse distinct invalid bytes to U+FFFD.
  // Only the runner's maxBuffer bounds the listing; overflow fails the read closed.
  const stdout = await readGitRawStdout(
    runGit,
    DIFF_LOG_ARGS,
    {
      stdin: `${commitOids.join('\n')}\n`,
      encoding: 'latin1'
    },
    swallowErrors
  )
  if (stdout === null) {
    return null
  }
  const diffs = new Map<string, string>()
  let pending: { oid: string; diffStart: number } | undefined
  for (const header of stdout.matchAll(COMMIT_HEADER_LINE)) {
    if (pending) {
      diffs.set(
        pending.oid,
        await normalizeCommitDiff(stdout.slice(pending.diffStart, header.index))
      )
    }
    pending = { oid: header[1] ?? '', diffStart: header.index + header[0].length }
  }
  if (pending) {
    diffs.set(pending.oid, await normalizeCommitDiff(stdout.slice(pending.diffStart)))
  }
  return diffs
}

export type ExactDiffTwinAnalysis = {
  rightCommitsHaveExactLeftTwins: boolean
  leftHasPatchIdCollision: boolean
}

/**
 * Why: patch-ids ignore all whitespace, even inside string literals, so a patch-id match alone can
 * hide a real change. Every right-only commit needs its own left twin whose diff is identical,
 * with whitespace on +/- lines kept as is.
 */
export async function analyzeExactDiffTwins(
  runGit: ExactCommitDiffExec,
  leftOid: string,
  rightOid: string,
  options: { skipMerges: boolean; swallowErrors: boolean; checkLeftCollision: boolean }
): Promise<ExactDiffTwinAnalysis> {
  const { skipMerges, swallowErrors, checkLeftCollision } = options
  const mergeArgs = skipMerges ? ['--no-merges'] : []
  const marked = (
    await readGitTrimmedStdout(
      runGit,
      ['rev-list', '--cherry-mark', '--left-right', ...mergeArgs, `${leftOid}...${rightOid}`],
      swallowErrors
    )
  )?.split(/\r?\n/)
  if (!marked) {
    return { rightCommitsHaveExactLeftTwins: false, leftHasPatchIdCollision: false }
  }
  const hasUnmatchedRight = marked.some((line) => line.startsWith('>'))
  if (hasUnmatchedRight && !checkLeftCollision) {
    return { rightCommitsHaveExactLeftTwins: false, leftHasPatchIdCollision: false }
  }
  const equivalent = marked.filter((line) => line.startsWith('=')).map((line) => line.slice(1))
  if (equivalent.length === 0) {
    return { rightCommitsHaveExactLeftTwins: false, leftHasPatchIdCollision: false }
  }
  const [rightOnly, diffs] = await Promise.all([
    // `--left-right` prints `=` in place of the side for matched commits; this walk computes no patch-ids.
    readGitTrimmedStdout(
      runGit,
      ['rev-list', ...mergeArgs, `${leftOid}..${rightOid}`],
      swallowErrors
    ),
    readNormalizedCommitDiffs(runGit, equivalent, swallowErrors)
  ])
  if (!rightOnly || !diffs) {
    return { rightCommitsHaveExactLeftTwins: false, leftHasPatchIdCollision: false }
  }
  const rightCommits = rightOnly.split(/\r?\n/)
  const rightCommitSet = new Set(rightCommits)
  // Why: git pairs twins by patch-id lookup, so one left commit can vouch for several right commits.
  const unclaimedLeftDiffs = new Map<string, number>()
  const rightEquivalentDiffs = new Set<string>()
  const leftEquivalent: string[] = []
  for (const [at, oid] of equivalent.entries()) {
    const diff = diffs.get(oid)
    if (rightCommitSet.has(oid)) {
      if (diff !== undefined) {
        rightEquivalentDiffs.add(diff)
      }
    } else {
      leftEquivalent.push(oid)
      if (diff !== undefined) {
        unclaimedLeftDiffs.set(diff, (unclaimedLeftDiffs.get(diff) ?? 0) + 1)
      }
    }
    await yieldAfterEachSliceOfCommits(at)
  }
  let leftHasPatchIdCollision = false
  if (checkLeftCollision) {
    for (const [at, oid] of leftEquivalent.entries()) {
      const diff = diffs.get(oid)
      if (diff === undefined || !rightEquivalentDiffs.has(diff)) {
        leftHasPatchIdCollision = true
        break
      }
      await yieldAfterEachSliceOfCommits(at)
    }
  }
  let rightCommitsHaveExactLeftTwins = !hasUnmatchedRight
  if (rightCommitsHaveExactLeftTwins) {
    for (const [at, oid] of rightCommits.entries()) {
      const diff = diffs.get(oid)
      const unclaimed = diff === undefined ? 0 : (unclaimedLeftDiffs.get(diff) ?? 0)
      if (diff === undefined || unclaimed === 0) {
        rightCommitsHaveExactLeftTwins = false
        break
      }
      unclaimedLeftDiffs.set(diff, unclaimed - 1)
      await yieldAfterEachSliceOfCommits(at)
    }
  }
  return { rightCommitsHaveExactLeftTwins, leftHasPatchIdCollision }
}

export async function branchOnlyCommitsLandExactly(
  runGit: GitBranchCleanupExec,
  targetOid: string,
  branchOid: string
): Promise<boolean> {
  const { rightCommitsHaveExactLeftTwins } = await analyzeExactDiffTwins(
    runGit,
    targetOid,
    branchOid,
    {
      skipMerges: true,
      swallowErrors: true,
      checkLeftCollision: false
    }
  )
  return rightCommitsHaveExactLeftTwins
}
