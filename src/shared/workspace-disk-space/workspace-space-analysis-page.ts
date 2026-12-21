import type {
  WorkspaceSpaceAnalysis,
  WorkspaceSpaceAnalysisHeader,
  WorkspaceSpaceAnalysisPage,
  WorkspaceSpaceRepoSummary,
  WorkspaceSpaceWorktree
} from './workspace-space-types'

/** Keeps each RPC reply well below transport frame limits while preserving acknowledged flow control. */
export const WORKSPACE_SPACE_PAGE_MAX_BYTES = 512 * 1024

const PAGE_ENVELOPE_OVERHEAD_BYTES = 256
const MIN_ROW_BUDGET_BYTES = 1024
const utf8Encoder = new TextEncoder()

function utf8JsonBytes(value: unknown): number {
  return utf8Encoder.encode(JSON.stringify(value)).byteLength
}

export function toWorkspaceSpaceAnalysisHeader(
  analysis: WorkspaceSpaceAnalysis
): WorkspaceSpaceAnalysisHeader {
  return {
    scannedAt: analysis.scannedAt,
    totalSizeBytes: analysis.totalSizeBytes,
    reclaimableBytes: analysis.reclaimableBytes,
    worktreeCount: analysis.worktreeCount,
    scannedWorktreeCount: analysis.scannedWorktreeCount,
    unavailableWorktreeCount: analysis.unavailableWorktreeCount,
    repoCount: analysis.repos.length
  }
}

/** Incrementally checks whether an analysis fits in one bounded frame without serializing it whole. */
export function fitsWorkspaceSpaceSingleFrame(
  analysis: WorkspaceSpaceAnalysis,
  maxBytes = WORKSPACE_SPACE_PAGE_MAX_BYTES
): boolean {
  let usedBytes =
    utf8JsonBytes(toWorkspaceSpaceAnalysisHeader(analysis)) + PAGE_ENVELOPE_OVERHEAD_BYTES
  if (usedBytes > maxBytes) {
    return false
  }
  for (const repo of analysis.repos) {
    usedBytes += utf8JsonBytes(repo) + 1
    if (usedBytes > maxBytes) {
      return false
    }
  }
  for (const worktree of analysis.worktrees) {
    usedBytes += utf8JsonBytes(worktree) + 1
    if (usedBytes > maxBytes) {
      return false
    }
  }
  return true
}

const MAX_OVERSIZED_ERROR_CHARS = 1024

function truncateOversizedError(error: string | null): string | null {
  return error !== null && error.length > MAX_OVERSIZED_ERROR_CHARS
    ? `${error.slice(0, MAX_OVERSIZED_ERROR_CHARS)}…`
    : error
}

function compactOversizedRepoRow(
  repo: WorkspaceSpaceRepoSummary,
  rowBudget: number
): WorkspaceSpaceRepoSummary {
  if (utf8JsonBytes(repo) + 1 <= rowBudget) {
    return repo
  }
  return { ...repo, error: truncateOversizedError(repo.error) }
}

function compactOversizedWorktreeRow(
  worktree: WorkspaceSpaceWorktree,
  rowBudget: number
): WorkspaceSpaceWorktree {
  if (utf8JsonBytes(worktree) + 1 <= rowBudget) {
    return worktree
  }
  let omittedCount = worktree.omittedTopLevelItemCount
  let omittedBytes = worktree.omittedTopLevelSizeBytes
  const kept = [...worktree.topLevelItems]
  let candidate: WorkspaceSpaceWorktree = {
    ...worktree,
    error: truncateOversizedError(worktree.error),
    topLevelItems: kept,
    omittedTopLevelItemCount: omittedCount,
    omittedTopLevelSizeBytes: omittedBytes
  }
  while (kept.length > 0 && utf8JsonBytes(candidate) + 1 > rowBudget) {
    const dropped = kept.pop()
    if (!dropped) {
      break
    }
    const isSyntheticOtherBucket =
      dropped.kind === 'other' &&
      dropped.path === '' &&
      dropped.name === 'Other' &&
      worktree.omittedTopLevelItemCount > 0
    if (!isSyntheticOtherBucket) {
      omittedCount += 1
      omittedBytes += dropped.sizeBytes
    }
    candidate = {
      ...candidate,
      topLevelItems: kept,
      omittedTopLevelItemCount: omittedCount,
      omittedTopLevelSizeBytes: omittedBytes
    }
  }
  return candidate
}

export function sliceWorkspaceSpaceAnalysisPage(
  analysis: WorkspaceSpaceAnalysis,
  options: {
    analysisId: string
    repoOffset?: number
    worktreeOffset?: number
    maxBytes?: number
  }
): WorkspaceSpaceAnalysisPage {
  const header = toWorkspaceSpaceAnalysisHeader(analysis)
  const maxBytes = options.maxBytes ?? WORKSPACE_SPACE_PAGE_MAX_BYTES
  const rowBudget = Math.max(
    MIN_ROW_BUDGET_BYTES,
    maxBytes - utf8JsonBytes(header) - PAGE_ENVELOPE_OVERHEAD_BYTES
  )
  const startRepo = Math.min(Math.max(0, options.repoOffset ?? 0), analysis.repos.length)
  const startWorktree = Math.min(
    Math.max(0, options.worktreeOffset ?? 0),
    analysis.worktrees.length
  )

  const repos: WorkspaceSpaceRepoSummary[] = []
  const worktrees: WorkspaceSpaceWorktree[] = []
  let usedBytes = 0
  let nextRepoOffset = startRepo
  let nextWorktreeOffset = startWorktree

  while (nextRepoOffset < analysis.repos.length) {
    const rawRepo = analysis.repos[nextRepoOffset]
    const repo = repos.length === 0 ? compactOversizedRepoRow(rawRepo, rowBudget) : rawRepo
    const rowBytes = utf8JsonBytes(repo) + 1
    if (repos.length > 0 && usedBytes + rowBytes > rowBudget) {
      break
    }
    repos.push(repo)
    usedBytes += rowBytes
    nextRepoOffset += 1
  }

  if (nextRepoOffset >= analysis.repos.length) {
    while (nextWorktreeOffset < analysis.worktrees.length) {
      const rawWorktree = analysis.worktrees[nextWorktreeOffset]
      const isEmptyPage = repos.length === 0 && worktrees.length === 0
      const worktree = isEmptyPage
        ? compactOversizedWorktreeRow(rawWorktree, rowBudget)
        : rawWorktree
      const rowBytes = utf8JsonBytes(worktree) + 1
      if (!isEmptyPage && usedBytes + rowBytes > rowBudget) {
        break
      }
      worktrees.push(worktree)
      usedBytes += rowBytes
      nextWorktreeOffset += 1
    }
  }

  return {
    analysisId: options.analysisId,
    header,
    repos,
    worktrees,
    nextRepoOffset,
    nextWorktreeOffset,
    done: nextRepoOffset >= analysis.repos.length && nextWorktreeOffset >= analysis.worktrees.length
  }
}
