import type {
  CheckStatus,
  PRMergeableState,
  PRState
} from '../../github/pull-requests/pull-request-types'

/** Gitea's `state` query knows open/closed/all; merged PRs are closed ones with `merged: true`. */
export const GITEA_PR_LIST_STATES = ['open', 'closed', 'merged', 'all'] as const
export type GiteaPrListState = (typeof GITEA_PR_LIST_STATES)[number]

/** Every `Do` a merge may name; `manually-merged` is an admin action and stays off the phone. */
export const GITEA_MERGE_METHODS = [
  'merge',
  'squash',
  'rebase',
  'rebase-merge',
  'fast-forward-only'
] as const
export type GiteaMergeMethod = (typeof GITEA_MERGE_METHODS)[number]

export type GiteaPrFileStatus =
  | 'added'
  | 'modified'
  | 'removed'
  | 'renamed'
  | 'copied'
  | 'changed'
  | 'unchanged'

export type GiteaPrLabel = { name: string; color: string; description?: string }

/** The repository a PR belongs to; the phone keys its viewed-file memory by these. */
export type GiteaPrRepo = { host: string; owner: string; repo: string }

export type GiteaPrSummary = {
  number: number
  title: string
  state: PRState
  url: string
  author: string | null
  authorAvatarUrl: string | null
  headRef: string
  /** `owner:branch` when the head lives in a fork; absent for same-repo heads. */
  headLabel: string | null
  baseRef: string
  headSha: string | null
  createdAt: string
  updatedAt: string
  mergedAt: string | null
  draft: boolean
  mergeable: PRMergeableState
  labels: GiteaPrLabel[]
  additions: number
  deletions: number
  changedFiles: number
  /** The combined status of the head commit; neutral when nothing reported one. */
  status: CheckStatus
  repo: GiteaPrRepo
}

export type GiteaPrListPage = {
  items: GiteaPrSummary[]
  /** The last server page read for this call; a filtered read looks ahead, so the next page is `page + 1`. */
  page: number
  hasMore: boolean
  /** The server's total for the query, when it sent a count header. */
  totalCount: number | null
}

export type GiteaPrReviewSummary = {
  approvedBy: string[]
  changesRequestedBy: string[]
  /** Latest official reviews that only commented. */
  commentCount: number
  /** Reviewers the PR waits on, as the server lists them. */
  requestedReviewers: string[]
  decision: 'approved' | 'changes_requested' | 'review_required' | null
  /** True when review pages failed or hit the cap, so `decision` is withheld as unknown. */
  incomplete?: boolean
}

export type GiteaPrMergeSettings = {
  allowed: GiteaMergeMethod[]
  default: GiteaMergeMethod
}

export type GiteaPrDetails = GiteaPrSummary & {
  body: string
  mergedBy: string | null
  mergeCommitSha: string | null
  mergeBaseSha: string | null
  commentCount: number
  reviewCommentsCount: number
  review: GiteaPrReviewSummary
  merge: GiteaPrMergeSettings
}

export type GiteaPrCheckKind = 'status' | 'action'

export type GiteaPrCheck = {
  id: string
  kind: GiteaPrCheckKind
  name: string
  status: 'queued' | 'in_progress' | 'completed'
  conclusion:
    | 'success'
    | 'failure'
    | 'cancelled'
    | 'timed_out'
    | 'neutral'
    | 'skipped'
    | 'pending'
    | null
  description: string | null
  url: string | null
  startedAt: string | null
  completedAt: string | null
}

export type GiteaPrChecks = {
  headSha: string | null
  checks: GiteaPrCheck[]
  summary: {
    total: number
    passed: number
    failed: number
    pending: number
    neutral: number
  }
  status: CheckStatus
  /** A later page or the Actions listing failed, so the lists above are not the whole truth. */
  incomplete: boolean
  /** The server runs no Actions, or its version predates the runs listing. */
  actionsUnavailable: boolean
}

export type GiteaPrFile = {
  path: string
  oldPath: string | null
  status: GiteaPrFileStatus
  additions: number
  deletions: number
  isBinary: boolean
  url: string | null
}

export type GiteaPrFiles = {
  headSha: string | null
  files: GiteaPrFile[]
  /** A later page failed, so the list may miss files. */
  incomplete: boolean
}

export type GiteaDiffLineKind = 'context' | 'add' | 'delete'

export type GiteaDiffLine = {
  kind: GiteaDiffLineKind
  text: string
  oldLineNumber: number | null
  newLineNumber: number | null
  /** The line ended without a newline, as `\ No newline at end of file` marks. */
  noFinalNewline?: boolean
}

export type GiteaDiffHunk = {
  oldStart: number
  oldLines: number
  newStart: number
  newLines: number
  lines: GiteaDiffLine[]
}

export type GiteaPrDiffFile = {
  path: string
  oldPath: string | null
  status: GiteaPrFileStatus
  isBinary: boolean
  additions: number
  deletions: number
  hunks: GiteaDiffHunk[]
  /** The diff's whole line count, which the payload below may only partly carry. */
  totalLines: number
  /** A large diff arrived collapsed; ask again with `expand` for its hunks. */
  collapsed: boolean
  /** The hunks stop short of the file's diff, at the line cap. */
  truncated: boolean
}

export type GiteaPrDiff = {
  headSha: string | null
  file: GiteaPrDiffFile | null
  /** Every file the diff names, so a missing `filePath` still tells the phone what exists. */
  paths: string[]
}

export type GiteaMergePrResult =
  | { ok: true; merged: boolean | null; url: string | null }
  | {
      ok: false
      code: 'not_found' | 'not_mergeable' | 'head_moved' | 'forbidden' | 'rejected' | 'unknown'
      error: string
    }
