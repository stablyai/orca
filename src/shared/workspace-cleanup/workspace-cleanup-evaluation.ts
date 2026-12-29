import type { WorkspaceCleanupBlocker, WorkspaceCleanupCandidate } from './workspace-cleanup'
import {
  hasEnabledWorkspaceCleanupRule,
  type ResolvedWorkspaceCleanupPolicy
} from './workspace-cleanup-policy'

const DAY_MS = 24 * 60 * 60 * 1000
// A workspace touched this recently may still be in use (a merged branch just checked out to read it).
export const WORKSPACE_CLEANUP_RULE_GRACE_MS = 60 * 60 * 1000

/** The rule that would remove a workspace. */
export type WorkspaceCleanupRuleReason =
  | 'bot-workspace'
  | 'merged'
  | 'unchanged'
  | 'inactive'
  | 'automation-run'
  | 'orchestration-worker'

/** Why the runner leaves a workspace alone; one cause per workspace, the first that applies. */
export type WorkspaceCleanupKeepCause =
  | 'not-removable'
  | 'project-off'
  | 'rules-off'
  | 'pinned'
  | 'locked-by-git'
  | 'no-rule-matched'
  | 'waiting'
  | 'recently-active'
  | 'active-workspace'
  | 'agent-running'
  | 'bot-work-active'
  | 'bot-workspace-shared'
  | 'bot-storage-unverified'
  | 'open-pr'
  | 'terminal-running'
  | 'terminal-unknown'
  | 'unsaved-editor-changes'
  | 'uncommitted-changes'
  | 'unpushed-commits'
  | 'ignored-files'
  | 'git-unknown'
  | 'wsl-stopped'
  | 'archive-unavailable'
  | 'archive-script'
  | 'removing'
  | 'folder-workspace-sibling'

export type WorkspaceCleanupWaiting = { elapsedDays: number; afterDays: number }

export type WorkspaceCleanupEvaluation =
  | { action: 'delete' | 'archive'; reason: WorkspaceCleanupRuleReason }
  | {
      action: 'keep'
      cause: WorkspaceCleanupKeepCause
      /** The rule that matched, when a protection is what kept it. */
      reason?: WorkspaceCleanupRuleReason
      /** Set for 'waiting': the time rule closest to firing. */
      waiting?: WorkspaceCleanupWaiting
    }

export type WorkspaceCleanupEvaluationInput = Pick<
  WorkspaceCleanupCandidate,
  'reasons' | 'blockers' | 'lastActivityAt' | 'activityUnreadable' | 'git' | 'orchestrationWorker'
> & {
  /** True when the workspace is bot-associated (or bot storage could not be verified on a bot host). */
  botAssociated?: boolean
}

const NOT_REMOVABLE_BLOCKERS: ReadonlySet<WorkspaceCleanupBlocker> = new Set([
  'main-worktree',
  'folder-repo'
])

const BOT_HOLD_KEEP_CAUSES = [
  ['bot-work-active', 'bot-work-active'],
  ['bot-workspace-shared', 'bot-workspace-shared'],
  ['bot-storage-unverified', 'bot-storage-unverified']
] as const satisfies readonly [WorkspaceCleanupBlocker, WorkspaceCleanupKeepCause][]

// Priority order: the first present blocker names the keep cause.
const PROTECTIONS: readonly [WorkspaceCleanupBlocker, WorkspaceCleanupKeepCause][] = [
  ['locked-by-git', 'locked-by-git'],
  ['active-workspace', 'active-workspace'],
  ['live-agent', 'agent-running'],
  ['bot-work-active', 'bot-work-active'],
  ['bot-workspace-shared', 'bot-workspace-shared'],
  ['bot-storage-unverified', 'bot-storage-unverified'],
  ['open-pr', 'open-pr'],
  ['running-terminal', 'terminal-running'],
  ['terminal-liveness-unknown', 'terminal-unknown'],
  ['dirty-editor-buffer', 'unsaved-editor-changes'],
  ['dirty-files', 'uncommitted-changes'],
  ['unpushed-commits', 'unpushed-commits'],
  ['ignored-files', 'ignored-files'],
  ['unknown-base', 'git-unknown'],
  ['git-status-error', 'git-unknown'],
  ['ssh-disconnected', 'git-unknown'],
  ['wsl-stopped', 'git-unknown']
]

type RuleMatch =
  | { reason: WorkspaceCleanupRuleReason }
  | { waitingFor: WorkspaceCleanupRuleReason; waiting: WorkspaceCleanupWaiting }

function timeRuleMatch(
  reason: WorkspaceCleanupRuleReason,
  afterDays: number,
  elapsedMs: number
): RuleMatch {
  return elapsedMs >= afterDays * DAY_MS
    ? { reason }
    : {
        waitingFor: reason,
        waiting: { elapsedDays: Math.floor(Math.max(0, elapsedMs) / DAY_MS), afterDays }
      }
}

function matchRules(
  input: WorkspaceCleanupEvaluationInput,
  policy: ResolvedWorkspaceCleanupPolicy,
  elapsedMs: number
): RuleMatch[] {
  const { rules } = policy
  const matches: RuleMatch[] = []
  if (rules.botWorkspaces.enabled && input.reasons.includes('bot-workspace')) {
    matches.push({ reason: 'bot-workspace' })
  }
  if (rules.merged.enabled && input.reasons.includes('merged')) {
    matches.push({ reason: 'merged' })
  }
  if (rules.automationRuns.enabled && input.reasons.includes('automation-run')) {
    matches.push({ reason: 'automation-run' })
  }
  if (rules.orchestrationWorkers.enabled && input.reasons.includes('orchestration-worker')) {
    matches.push({ reason: 'orchestration-worker' })
  }
  if (rules.unchanged.enabled && input.reasons.includes('unchanged')) {
    matches.push(timeRuleMatch('unchanged', rules.unchanged.afterDays, elapsedMs))
  }
  if (rules.inactive.enabled) {
    matches.push(timeRuleMatch('inactive', rules.inactive.afterDays, elapsedMs))
  }
  return matches
}

type WorkspaceCleanupRuleCheck =
  | 'disabled'
  | 'not-evaluated'
  | 'matched'
  | { waiting: WorkspaceCleanupWaiting }
  | 'no-bot-association'
  | 'bot-workspace-not-eligible'
  | 'bot-work-active'
  | 'bot-workspace-shared'
  | 'bot-storage-unverified'
  | 'head-not-confirmed-in-merged-review'
  | 'review-closed-unmerged'
  | 'detached-head-without-merge-proof'
  | 'no-merge-proof'
  | 'review-open-or-unverified'
  | 'classified-as-unchanged'
  | 'classified-as-merged'
  | 'base-comparison-unavailable'
  | 'commits-ahead-of-base'
  | 'eligible-automation-run-not-confirmed'
  | 'worker-release-not-confirmed'
  | 'worker-lookup-unavailable'
  | 'released-worker-head-not-confirmed-landed-or-pushed'

export type WorkspaceCleanupRuleChecks = Record<
  WorkspaceCleanupRuleReason,
  WorkspaceCleanupRuleCheck
>

function missingMerge(input: WorkspaceCleanupEvaluationInput, branch: string) {
  const { merge } = input.git
  if (merge?.mergedReview) {
    return 'head-not-confirmed-in-merged-review'
  }
  if (merge?.closedReview) {
    return 'review-closed-unmerged'
  }
  if (input.blockers.includes('open-pr')) {
    return 'review-open-or-unverified'
  }
  if (input.reasons.includes('unchanged')) {
    return 'classified-as-unchanged'
  }
  return branch === 'HEAD' ? 'detached-head-without-merge-proof' : 'no-merge-proof'
}

export function explainWorkspaceCleanupRules(
  input: WorkspaceCleanupEvaluationInput,
  policy: ResolvedWorkspaceCleanupPolicy,
  now: number,
  branch: string,
  cause: WorkspaceCleanupKeepCause
): WorkspaceCleanupRuleChecks {
  const { rules } = policy
  const skipped = ['not-removable', 'project-off', 'rules-off', 'pinned', 'removing'].includes(
    cause
  )
  const check = ({ enabled }: { enabled: boolean }, miss: WorkspaceCleanupRuleCheck) =>
    !enabled ? 'disabled' : skipped ? 'not-evaluated' : miss
  const botHold = BOT_HOLD_KEEP_CAUSES.find(([blocker]) => input.blockers.includes(blocker))
  const checks: WorkspaceCleanupRuleChecks = {
    'bot-workspace': check(
      rules.botWorkspaces,
      botHold?.[1] ?? (input.botAssociated ? 'bot-workspace-not-eligible' : 'no-bot-association')
    ),
    merged: check(rules.merged, missingMerge(input, branch)),
    unchanged: check(
      rules.unchanged,
      input.reasons.includes('merged')
        ? 'classified-as-merged'
        : input.git.merge && input.git.merge.aheadOfDefault > 0
          ? 'commits-ahead-of-base'
          : 'base-comparison-unavailable'
    ),
    inactive: check(rules.inactive, 'not-evaluated'),
    'automation-run': check(rules.automationRuns, 'eligible-automation-run-not-confirmed'),
    'orchestration-worker': check(
      rules.orchestrationWorkers,
      input.orchestrationWorker === 'unverified'
        ? 'worker-lookup-unavailable'
        : input.orchestrationWorker === 'released'
          ? 'released-worker-head-not-confirmed-landed-or-pushed'
          : 'worker-release-not-confirmed'
    )
  }
  if (!skipped) {
    for (const match of matchRules(input, policy, now - input.lastActivityAt)) {
      if ('reason' in match) {
        checks[match.reason] = 'matched'
      } else {
        checks[match.waitingFor] = { waiting: match.waiting }
      }
    }
  }
  return checks
}

function closestWaiting(matches: RuleMatch[]): WorkspaceCleanupWaiting | undefined {
  let closest: WorkspaceCleanupWaiting | undefined
  for (const match of matches) {
    if (
      'waiting' in match &&
      (!closest ||
        match.waiting.afterDays - match.waiting.elapsedDays <
          closest.afterDays - closest.elapsedDays)
    ) {
      closest = match.waiting
    }
  }
  return closest
}

function protectionCause(
  input: WorkspaceCleanupEvaluationInput,
  policy: ResolvedWorkspaceCleanupPolicy,
  reason: WorkspaceCleanupRuleReason
): WorkspaceCleanupKeepCause | null {
  for (const [blocker, cause] of PROTECTIONS) {
    if (reason === 'bot-workspace') {
      // Bot qualification already decided branch-backed commit safety and allows ignored files.
      if (blocker === 'ignored-files' || blocker === 'unpushed-commits') {
        continue
      }
    } else if (blocker === 'ignored-files' && policy.rules.keepWhen !== 'any-local-files') {
      continue
    }
    if (input.blockers.includes(blocker)) {
      return blocker === 'wsl-stopped' && input.git.stoppedWslDistro ? 'wsl-stopped' : cause
    }
  }
  // Removal needs fresh proof that nothing is uncommitted and nobody used it; absent evidence is neither.
  if (input.git.checkedAt === null || input.git.clean === null || input.activityUnreadable) {
    return 'git-unknown'
  }
  return input.git.clean && !input.git.atRiskLocalFiles?.trackedEdits ? null : 'uncommitted-changes'
}

/** The one decision every cleanup entry point shares: what the runner does with a workspace now. */
export function evaluateWorkspaceCleanup(
  input: WorkspaceCleanupEvaluationInput,
  policy: ResolvedWorkspaceCleanupPolicy,
  now: number
): WorkspaceCleanupEvaluation {
  if (input.blockers.some((blocker) => NOT_REMOVABLE_BLOCKERS.has(blocker))) {
    return { action: 'keep', cause: 'not-removable' }
  }
  if (policy.source === 'project-off') {
    return { action: 'keep', cause: 'project-off' }
  }
  if (!hasEnabledWorkspaceCleanupRule(policy.rules)) {
    return { action: 'keep', cause: 'rules-off' }
  }
  if (input.blockers.includes('pinned')) {
    return { action: 'keep', cause: 'pinned' }
  }
  const elapsedMs = now - input.lastActivityAt
  const matches = matchRules(input, policy, elapsedMs)
  const matched = matches.find(
    (match): match is { reason: WorkspaceCleanupRuleReason } => 'reason' in match
  )
  if (!matched) {
    const waiting = closestWaiting(matches)
    if (waiting) {
      return { action: 'keep', cause: 'waiting', waiting }
    }
    if (policy.rules.botWorkspaces.enabled && input.botAssociated) {
      for (const [blocker, cause] of BOT_HOLD_KEEP_CAUSES) {
        if (input.blockers.includes(blocker)) {
          return { action: 'keep', cause }
        }
      }
    }
    return { action: 'keep', cause: 'no-rule-matched' }
  }
  const { reason } = matched
  if (elapsedMs < WORKSPACE_CLEANUP_RULE_GRACE_MS) {
    return { action: 'keep', cause: 'recently-active', reason }
  }
  const protection = protectionCause(input, policy, reason)
  if (protection) {
    return { action: 'keep', cause: protection, reason }
  }
  if (reason !== 'inactive' || policy.rules.inactive.action === 'delete') {
    return { action: 'delete', reason }
  }
  return policy.inactiveActionSupported && input.git.missingCheckout !== true
    ? { action: 'archive', reason }
    : { action: 'keep', cause: 'archive-unavailable', reason }
}

export type WorkspaceCleanupFolderVerdict = {
  /** Host identity: a same-id worktree on another host is a different sibling. */
  identity: string
  /** The other worktrees listed under the same folder workspace, by host identity. */
  folderSiblings: readonly string[]
  evaluation: WorkspaceCleanupEvaluation
}

/** A folder workspace needs every repo's checkout: its worktrees go together or not at all. */
export function keepFolderWorkspaceSiblings(
  verdicts: readonly WorkspaceCleanupFolderVerdict[]
): WorkspaceCleanupEvaluation[] {
  // A sibling with no verdict here (another host's, say) is not known to go, so it stays.
  const going = new Set(
    verdicts
      .filter(({ evaluation }) => evaluation.action !== 'keep' || evaluation.cause === 'removing')
      .map((verdict) => verdict.identity)
  )
  // Folder members share one array reference, so check each group's list once instead of K times.
  const heldByList = new Map<readonly string[], boolean>()
  const hasHeldSibling = (siblings: readonly string[]): boolean => {
    let held = heldByList.get(siblings)
    if (held === undefined) {
      held = siblings.some((id) => !going.has(id))
      heldByList.set(siblings, held)
    }
    return held
  }
  return verdicts.map(({ folderSiblings, evaluation }) =>
    evaluation.action !== 'keep' && hasHeldSibling(folderSiblings)
      ? { action: 'keep', cause: 'folder-workspace-sibling', reason: evaluation.reason }
      : evaluation
  )
}
