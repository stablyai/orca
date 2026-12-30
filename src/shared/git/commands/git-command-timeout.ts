import { classifyGitCommand, findGitSubcommandIndex } from './git-command-classification'

export const GIT_READ_TIMEOUT_MS = 120_000

// Optional local comparisons can defer to the next refresh when a large merge stalls.
export const GIT_MERGE_PREVIEW_TIMEOUT_MS = 15_000

export class GitCommandTimeoutError extends Error {
  readonly timeoutMs: number

  constructor(timeoutMs: number) {
    super('git timed out.')
    this.name = 'GitCommandTimeoutError'
    this.timeoutMs = timeoutMs
  }
}

export function gitCommandTimeoutMs(
  args: readonly string[],
  explicitTimeoutMs: number | undefined,
  defaultReadTimeoutMs = GIT_READ_TIMEOUT_MS
): number | undefined {
  return (
    explicitTimeoutMs ??
    (classifyGitCommand(args) === 'read' || isMergeTree(args) ? defaultReadTimeoutMs : undefined)
  )
}

// Why: merge-tree only computes a tree, so a stuck one (e.g. on a lazy fetch) must still hit a deadline.
function isMergeTree(args: readonly string[]): boolean {
  return args[findGitSubcommandIndex(args)] === 'merge-tree'
}
