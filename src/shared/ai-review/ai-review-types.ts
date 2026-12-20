// AI review passes: reviewers run headless on the workspace's host; their findings land as tagged diff notes.

export const AI_REVIEW_SEVERITIES = ['blocker', 'should-fix', 'nit', 'note'] as const
export type AiReviewSeverity = (typeof AI_REVIEW_SEVERITIES)[number]

export type AiReviewRange =
  | { kind: 'uncommitted' }
  | { kind: 'branch'; baseRef: string }
  /** A captured commit or tree, reviewed in a temporary checkout, never the live working tree. */
  | { kind: 'snapshot'; treeish: string; base?: string }

/** Built-in reviewers; a custom command reviewer is `custom:<id>`. */
export const AI_REVIEW_AGENT_REVIEWERS = ['claude', 'codex'] as const
export const CODERABBIT_REVIEWER_ID = 'coderabbit'
export const CUSTOM_REVIEWER_PREFIX = 'custom:'

export type AiReviewReviewer = {
  id: string
  label: string
  available: boolean
  /** Why it cannot run on this host, e.g. the CLI is not installed. */
  unavailableReason?: string
}

export type AiReviewReviewerState = 'queued' | 'running' | 'done' | 'failed' | 'canceled'

export type AiReviewReviewerStatus = {
  reviewerId: string
  label: string
  state: AiReviewReviewerState
  /** Failure reason as the reviewer reported it (e.g. a usage limit). */
  error?: string
  findingCount?: number
  /** Set when the output could not be read as findings and was kept as one general note. */
  generalNote?: boolean
  startedAt?: number
  finishedAt?: number
}

/** `interrupted`: the host restarted or lost the run before it finished; written findings stay. */
export type AiReviewRunState = 'running' | 'done' | 'interrupted'

export type AiReviewRunStatus = {
  runId: string
  worktreeId: string
  range: AiReviewRange
  state: AiReviewRunState
  /** Who asked for the run, e.g. `bot:review`; absent for a person in the app. */
  origin?: string
  /** Identifies the reviewed diff, so callers can skip unchanged work. */
  diffHash?: string
  startedAt: number
  finishedAt?: number
  reviewers: AiReviewReviewerStatus[]
}

/** One reviewer's view of a finding another reviewer flagged on the same lines. */
export type AiReviewAlsoFlagged = {
  reviewerId: string
  reviewerLabel: string
  severity: AiReviewSeverity
  title: string
  body: string
  /** Its own run, origin and lines, restored when it becomes the note's primary finding. */
  runId?: string
  origin?: string
  startLine?: number
  lineNumber?: number
}

/** Which kind of diff a finding describes; a re-run replaces only findings of its own kind. */
export type AiReviewNoteKind = 'uncommitted' | 'branch' | 'snapshot'

/** Persisted on a DiffComment that came from a review pass. */
export type AiReviewNoteTag = {
  runId: string
  reviewerId: string
  reviewerLabel: string
  severity: AiReviewSeverity
  title: string
  /** The run's origin label, so a caller can find its own findings later. */
  origin?: string
  /** Set for a snapshot review, whose notes stay apart from live-tree findings. */
  kind?: 'snapshot'
  /** The primary reviewer's own severity when `severity` was raised by another reviewer's finding. */
  ownSeverity?: AiReviewSeverity
  also?: AiReviewAlsoFlagged[]
  /** Set once the note was handed over: every note in this chain is newer than `root`'s. */
  handOver?: AiReviewHandOver
}

export const AI_REVIEW_HAND_OVER_REVIEWER_LIMIT = 64

/** The chain's first note id, the note it was handed from, a hand-over count, and each reviewer that took it over. */
export type AiReviewHandOver = { root: string; from: string; count: number; reviewerIds: string[] }

export type AiReviewFinding = {
  filePath: string
  startLine?: number
  /** 0 is a whole-file (or general) finding. */
  lineNumber: number
  severity: AiReviewSeverity
  title: string
  body: string
}

export function isCustomReviewerId(id: string): boolean {
  return id.startsWith(CUSTOM_REVIEWER_PREFIX) && id.length > CUSTOM_REVIEWER_PREFIX.length
}

export function aiReviewRangeLabel(range: AiReviewRange): string {
  switch (range.kind) {
    case 'branch':
      return `branch vs ${range.baseRef}`
    case 'snapshot':
      return `snapshot ${range.treeish.slice(0, 12)}`
    case 'uncommitted':
      return 'uncommitted changes'
  }
}

export type AiReviewCustomReviewer = {
  id: string
  label: string
  /** Shell-free command template; `{prompt}` marks the prompt argument, else the prompt goes on stdin. */
  command: string
}

/** Client-side preferences; each run sends them so a remote host reviews with the user's own template. */
export type AiReviewSettings = {
  promptTemplate?: string
  defaultReviewers?: string[]
  customReviewers?: AiReviewCustomReviewer[]
}

export type AiReviewGlobalSettings = {
  aiReview?: AiReviewSettings
}
