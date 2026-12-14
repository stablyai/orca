import { yieldToEventLoop } from '../../concurrency/event-loop-yield'
import type { GitBranchCleanupExec } from './git-branch-cleanup'
import { readOptionalGitRawStdout, readOptionalGitStdout } from './git-optional-stdout'

const COMMIT_HEADER_LINE = /^commit ([0-9a-f]{40}|[0-9a-f]{64})$/gm
// Why: the same edit at another place prints the same lines, so only a hunk's line range tells them apart.
// The text after the range is the nearest heading above the hunk, which other commits may reword.
const HUNK_HEADING_OR_BLANK_LINE = /^(?:(@@ [^@\n]* @@)[^\n]*|\n)/gm
// Why: patch-id skips `\ No newline` markers; after a context line one only says both sides lack it.
const NO_NEWLINE_MARKER_AFTER_CONTEXT = /^( [^\n]*)\n\\ [^\n]*/gm
// Why: context stripped of whitespace as patch-id does, so diffs only match within one patch-id group.
// Lines with no whitespace after the marker are already stripped, so they skip the callback.
const CONTEXT_LINE_WITH_WHITESPACE = /^ [^\t\r \n]*[\t\r ][^\n]*/gm
// Git's isspace(): \s would also strip bytes such as latin1 0xA0 that patch-id keeps.
const PATCH_ID_WHITESPACE = /[\t\r ]+/g
// Why: `log -p` prints no content for binary files, so their blob IDs are the only proof of equality.
const TEXT_INDEX_LINE = /^index [^\n]*\n(?!Binary files )/gm
// Why: a slice ends only before a +/- line, so no pattern above spans two slices.
const SLICE_END_BEFORE_CHANGED_LINE = /\n(?=[+-])/g
// Keeps each synchronous step on the main process to about a millisecond.
const NORMALIZE_SLICE_CHARS = 64 * 1024
const COMPARED_COMMITS_PER_SLICE = 1000

const DIFF_LOG_ARGS = [
  'log',
  '--no-walk=unsorted',
  '-p',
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
    .replace(HUNK_HEADING_OR_BLANK_LINE, '$1')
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

/** Each listed commit's diff without hunk headings and context whitespace, keyed by commit OID. */
async function readNormalizedCommitDiffs(
  runGit: GitBranchCleanupExec,
  commitOids: string[]
): Promise<Map<string, string> | null> {
  // latin1 keeps one char per byte; UTF-8 decoding would collapse distinct invalid bytes to U+FFFD.
  // Only the runner's maxBuffer bounds the listing; overflow fails the read and keeps the branch.
  const stdout = await readOptionalGitRawStdout(runGit, DIFF_LOG_ARGS, {
    stdin: `${commitOids.join('\n')}\n`,
    encoding: 'latin1'
  })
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

/**
 * Why: patch-ids ignore all whitespace, even inside string literals, so a patch-id match alone can
 * hide a real change. Every branch-only commit needs its own target twin whose diff is identical,
 * with whitespace on +/- lines kept as is.
 */
export async function branchOnlyCommitsLandExactly(
  runGit: GitBranchCleanupExec,
  targetOid: string,
  branchOid: string
): Promise<boolean> {
  // Reject independent work without printing the entire target history for each branch.
  const markedSide = (side: '--right-only' | '--left-only') =>
    readOptionalGitStdout(runGit, [
      'rev-list',
      '--cherry-mark',
      side,
      '--no-merges',
      `${targetOid}...${branchOid}`
    ])
  const branch = (await markedSide('--right-only'))?.split(/\r?\n/)
  if (!branch || !branch.every((line) => line.startsWith('='))) {
    return false
  }
  const branchCommits = branch.map((line) => line.slice(1))
  const target = await markedSide('--left-only')
  if (!target) {
    return false
  }
  const twins = Array.from(target.matchAll(/^=([0-9a-f]+)$/gm), (match) => match[1])
  if (twins.length < branchCommits.length) {
    return false
  }
  const diffs = await readNormalizedCommitDiffs(runGit, [...branchCommits, ...twins])
  if (!diffs) {
    return false
  }
  // Why: git pairs twins by patch-id lookup, so one target commit can vouch for several branch commits.
  const unclaimedTargetDiffs = new Map<string, number>()
  for (const [at, oid] of twins.entries()) {
    const diff = diffs.get(oid)
    if (diff !== undefined) {
      unclaimedTargetDiffs.set(diff, (unclaimedTargetDiffs.get(diff) ?? 0) + 1)
    }
    await yieldAfterEachSliceOfCommits(at)
  }
  for (const [at, oid] of branchCommits.entries()) {
    const diff = diffs.get(oid)
    const unclaimed = diff === undefined ? 0 : (unclaimedTargetDiffs.get(diff) ?? 0)
    if (diff === undefined || unclaimed === 0) {
      return false
    }
    unclaimedTargetDiffs.set(diff, unclaimed - 1)
    await yieldAfterEachSliceOfCommits(at)
  }
  return true
}
