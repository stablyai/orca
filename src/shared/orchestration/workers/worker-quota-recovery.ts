import * as z from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  accessRank,
  type AgentChatPermissionChoice
} from '../../agent-launch/permissions/agent-chat-permission-values'
import {
  agentChatPermissionModes,
  savedChatPermissionMode
} from '../../agent-launch/permissions/agent-chat-permission-support'

export const WORKER_EXTERNAL_EFFECT_KINDS = [
  'git_push',
  'pull_request',
  'merge',
  'deploy',
  'external_write',
  'other'
] as const

export const WORKER_EXTERNAL_EFFECT_STATUSES = ['confirmed', 'not_started', 'uncertain'] as const

export const WORKER_VERIFICATION_STATUSES = ['passed', 'failed', 'not_run', 'unknown'] as const

export const WorkerVerificationCheckSchema = lazyZodSchema(() =>
  z.object({
    command: z.string().min(1).max(512).optional(),
    status: z.enum(WORKER_VERIFICATION_STATUSES),
    summary: z.string().max(1_000).optional(),
    checkedAt: z.string().min(1).max(64).optional()
  })
)
export type WorkerVerificationCheck = z.infer<typeof WorkerVerificationCheckSchema>

export const WorkerExternalEffectSchema = lazyZodSchema(() =>
  z.object({
    kind: z.enum(WORKER_EXTERNAL_EFFECT_KINDS),
    target: z.string().max(512).optional(),
    status: z.enum(WORKER_EXTERNAL_EFFECT_STATUSES),
    reference: z.string().max(512).optional(),
    note: z.string().max(1_000).optional(),
    observedAt: z.string().min(1).max(64)
  })
)
export type WorkerExternalEffect = z.infer<typeof WorkerExternalEffectSchema>

export const WorkerExhaustedPoolSummarySchema = lazyZodSchema(() =>
  z.object({
    poolId: z.string().min(1).max(64),
    fromAgent: z.string().min(1).max(64),
    fromModel: z.string().min(1).max(256).optional(),
    resetsAt: z.string().min(1).max(64).optional(),
    reason: z.string().max(512).optional()
  })
)
export type WorkerExhaustedPoolSummary = z.infer<typeof WorkerExhaustedPoolSummarySchema>

export const WorkerSuccessorSummarySchema = lazyZodSchema(() =>
  z.object({
    agent: z.string().min(1).max(64),
    model: z.string().min(1).max(256).optional(),
    effort: z.string().min(1).max(64).optional(),
    quotaPool: z.string().min(1).max(64),
    dispatchId: z.string().min(1).max(128).optional()
  })
)
export type WorkerSuccessorSummary = z.infer<typeof WorkerSuccessorSummarySchema>

export const WorkerTaskCheckpointInputSchema = lazyZodSchema(() =>
  z.object({
    taskId: z.string().min(1).max(128),
    worktreeId: z.string().min(1).max(256).nullable().optional(),
    dispatchId: z.string().min(1).max(128).nullable().optional(),
    branch: z.string().max(256).optional(),
    headSha: z.string().max(128).optional(),
    dirty: z.boolean().optional(),
    completedSteps: z.array(z.string().max(500)).max(200).default([]),
    pendingChanges: z.array(z.string().max(500)).max(200).default([]),
    verification: z.array(WorkerVerificationCheckSchema).max(100).default([]),
    externalEffects: z.array(WorkerExternalEffectSchema).max(100).default([]),
    summary: z.string().max(2_000).optional(),
    recordedBy: z.string().max(256).optional(),
    exhaustedPool: WorkerExhaustedPoolSummarySchema.optional(),
    successor: WorkerSuccessorSummarySchema.optional()
  })
)
export type WorkerTaskCheckpointInput = z.infer<typeof WorkerTaskCheckpointInputSchema>

export const WorkerTaskCheckpointSchema = lazyZodSchema(() =>
  WorkerTaskCheckpointInputSchema.extend({
    worktreeId: z.string().min(1).max(256).nullable(),
    dispatchId: z.string().min(1).max(128).nullable(),
    revision: z.number().int().positive(),
    updatedAt: z.string().min(1).max(64)
  })
)
export type WorkerTaskCheckpoint = z.infer<typeof WorkerTaskCheckpointSchema>

export const WorkerQuotaPoolRecordSchema = lazyZodSchema(() =>
  z.object({
    scopeId: z.string().min(1).max(128),
    poolId: z.string().min(1).max(64),
    state: z.enum(['available', 'exhausted']),
    exhaustedAt: z.string().min(1).max(64).optional(),
    resetsAt: z.string().min(1).max(64).optional(),
    resetsAtMs: z.number().int().positive().optional(),
    sourceDispatchId: z.string().min(1).max(128).optional(),
    sourceAgent: z.string().min(1).max(64).optional(),
    sourceModel: z.string().min(1).max(256).optional(),
    reason: z.string().max(512).optional(),
    reactivatedAt: z.string().min(1).max(64).optional()
  })
)
export type WorkerQuotaPoolRecord = z.infer<typeof WorkerQuotaPoolRecordSchema>

export type WorkerRecoverySkipCandidate = {
  agent: string
  model?: string
  effort?: string
  quotaPool: string
  reason: string
  detail?: string
}

export type WorkerRecoveryOutcome =
  | { kind: 'skipped_disabled'; reason: string }
  | { kind: 'skipped_non_quota'; failureKind?: string }
  | {
      kind: 'skipped_already_active'
      eventKey: string
      existingDispatchId?: string
      duplicate?: boolean
      previousStatus?: string
    }
  | {
      kind: 'paused_uncertain_side_effect'
      eventKey: string
      exhaustedPool: WorkerExhaustedPoolSummary
      uncertainEffects: WorkerExternalEffect[]
      checkpointRevision: number
      message: string
    }
  | {
      kind: 'paused_no_safe_candidate'
      eventKey: string
      exhaustedPool: WorkerExhaustedPoolSummary
      skippedCandidates: WorkerRecoverySkipCandidate[]
      checkpointRevision: number
      message: string
    }
  | {
      kind: 'resumed'
      eventKey: string
      exhaustedPool: WorkerExhaustedPoolSummary
      successor: WorkerSuccessorSummary
      successorDispatchId: string
      checkpointRevision: number
      reconciledEffects: WorkerExternalEffect[]
      permissionMode?: AgentChatPermissionChoice
    }

/** Strictly typed exhaustion check: transient, auth, test, and generic errors never exhaust a pool. */
export function isConfirmedQuotaExhaustion(failureKind: string | undefined): boolean {
  return failureKind === 'usageLimitReached'
}

export function isPoolExhaustedAt(
  pool: Pick<WorkerQuotaPoolRecord, 'state' | 'resetsAtMs'> | undefined,
  now: number
): boolean {
  if (!pool || pool.state !== 'exhausted') {
    return false
  }
  return pool.resetsAtMs === undefined || now < pool.resetsAtMs
}

export type PreservedPermissionResult =
  | { ok: true; mode: AgentChatPermissionChoice }
  | { ok: false; reason: string }

/** Preserves the interrupted worker's exact permission ceiling without ever escalating access. */
export function resolvePreservedPermissionMode(
  interruptedMode: AgentChatPermissionChoice | undefined,
  candidateAgent: string,
  options?: { acquisitionPending?: boolean }
): PreservedPermissionResult {
  if (options?.acquisitionPending) {
    return {
      ok: false,
      reason:
        'Interrupted worker permission acquisition is pending; cannot verify unchanged effective permission mode.'
    }
  }
  if (interruptedMode === undefined) {
    return {
      ok: false,
      reason:
        'Interrupted worker effective permission mode is unknown; refusing automatic fallback.'
    }
  }
  if (interruptedMode === 'own') {
    return {
      ok: false,
      reason:
        'Interrupted worker used agent-specific own permissions that cannot be verified unchanged on another agent.'
    }
  }
  const support = agentChatPermissionModes(candidateAgent)
  if (!support) {
    return {
      ok: false,
      reason: `Candidate agent ${candidateAgent} has no declared permission mode support.`
    }
  }
  const resolved = savedChatPermissionMode(support, interruptedMode)
  if (accessRank(resolved) > accessRank(interruptedMode)) {
    return {
      ok: false,
      reason: `Candidate permission ${resolved} exceeds interrupted worker permission ${interruptedMode}.`
    }
  }
  if (resolved !== interruptedMode) {
    return {
      ok: false,
      reason: `Candidate agent ${candidateAgent} does not support unchanged permission mode ${interruptedMode} (closest is ${resolved}).`
    }
  }
  return { ok: true, mode: resolved }
}

function formatCandidateLabel(entry: { agent: string; model?: string; effort?: string }): string {
  const details = [entry.model, entry.effort].filter(Boolean).join(', ')
  return details ? `${entry.agent} (${details})` : entry.agent
}

export function buildSuccessorResumeBrief(input: {
  checkpoint: WorkerTaskCheckpoint
  exhaustedPool: WorkerExhaustedPoolSummary
  successor: WorkerSuccessorSummary
  permissionMode?: AgentChatPermissionChoice
}): string {
  const { checkpoint, exhaustedPool, successor, permissionMode } = input
  const lines = [
    `Resuming task ${checkpoint.taskId} from durable checkpoint rev ${checkpoint.revision}.`,
    `Exhausted quota pool: ${exhaustedPool.poolId} (${formatCandidateLabel({ agent: exhaustedPool.fromAgent, model: exhaustedPool.fromModel })}${exhaustedPool.resetsAt ? `, resets ${exhaustedPool.resetsAt}` : ''}).`,
    `Assigned successor worker: ${formatCandidateLabel(successor)} in pool ${successor.quotaPool}.`
  ]
  if (permissionMode) {
    lines.push(`Permission mode (unchanged): ${permissionMode}.`)
  }
  if (checkpoint.worktreeId || checkpoint.branch || checkpoint.headSha) {
    lines.push(
      `Worktree: ${checkpoint.worktreeId ?? 'unspecified'}${checkpoint.branch ? `, branch ${checkpoint.branch}` : ''}${checkpoint.headSha ? `, head ${checkpoint.headSha}` : ''}${checkpoint.dirty !== undefined ? `, dirty=${checkpoint.dirty}` : ''}.`
    )
  }
  if (checkpoint.summary) {
    lines.push(`Summary: ${checkpoint.summary}`)
  }
  if (checkpoint.completedSteps.length > 0) {
    lines.push('Completed steps (do not redo):', ...checkpoint.completedSteps.map((s) => `- ${s}`))
  }
  if (checkpoint.pendingChanges.length > 0) {
    lines.push('Pending changes:', ...checkpoint.pendingChanges.map((s) => `- ${s}`))
  }
  if (checkpoint.verification.length > 0) {
    lines.push(
      'Verification status:',
      ...checkpoint.verification.map(
        (v) => `- [${v.status}] ${v.command ?? 'check'}${v.summary ? `: ${v.summary}` : ''}`
      )
    )
  }
  const confirmed = checkpoint.externalEffects.filter((e) => e.status === 'confirmed')
  if (confirmed.length > 0) {
    lines.push(
      'Confirmed external effects (DO NOT repeat):',
      ...confirmed.map(
        (e) =>
          `- ${e.kind}${e.target ? ` (${e.target})` : ''}${e.reference ? ` -> ${e.reference}` : ''}${e.note ? `: ${e.note}` : ''}`
      )
    )
  }
  const notStarted = checkpoint.externalEffects.filter((e) => e.status === 'not_started')
  if (notStarted.length > 0) {
    lines.push(
      'External effects confirmed NOT started:',
      ...notStarted.map((e) => `- ${e.kind}${e.target ? ` (${e.target})` : ''}`)
    )
  }
  lines.push(
    'Coordinating bot was not switched. Continue from the checkpoint and report completion.'
  )
  return lines.join('\n')
}

export function formatWorkerRecoveryReport(outcome: WorkerRecoveryOutcome): {
  subject: string
  body: string
  facts: Record<string, unknown>
} | null {
  if (outcome.kind === 'resumed') {
    const from = formatCandidateLabel({
      agent: outcome.exhaustedPool.fromAgent,
      model: outcome.exhaustedPool.fromModel
    })
    const to = formatCandidateLabel(outcome.successor)
    const reset = outcome.exhaustedPool.resetsAt
      ? ` (resets at ${outcome.exhaustedPool.resetsAt})`
      : ' (until manual reactivation)'
    return {
      subject: `Worker resumed on ${to} after ${outcome.exhaustedPool.poolId} exhausted`,
      body: [
        `Quota pool ${outcome.exhaustedPool.poolId} exhausted by ${from}${reset}.`,
        `Successor worker ${to} (pool ${outcome.successor.quotaPool}, dispatch ${outcome.successorDispatchId}) resumed from checkpoint rev ${outcome.checkpointRevision}.`,
        ...(outcome.permissionMode
          ? [`Permission mode preserved: ${outcome.permissionMode}.`]
          : []),
        'Coordinating bot was not switched.'
      ].join('\n'),
      facts: {
        recoveryKind: outcome.kind,
        exhaustedPool: outcome.exhaustedPool,
        successor: outcome.successor,
        successorDispatchId: outcome.successorDispatchId,
        checkpointRevision: outcome.checkpointRevision,
        coordinatorSwitched: false
      }
    }
  }
  if (outcome.kind === 'paused_uncertain_side_effect') {
    return {
      subject: `Worker recovery paused: uncertain side effects after ${outcome.exhaustedPool.poolId} exhausted`,
      body: [
        `Quota pool ${outcome.exhaustedPool.poolId} exhausted.`,
        outcome.message,
        ...outcome.uncertainEffects.map(
          (e) =>
            `- uncertain ${e.kind}${e.target ? ` (${e.target})` : ''}${e.note ? `: ${e.note}` : ''}`
        ),
        `Checkpoint rev ${outcome.checkpointRevision} is saved for inspection or manual coordinator handoff.`,
        'Coordinating bot was not switched.'
      ].join('\n'),
      facts: {
        recoveryKind: outcome.kind,
        exhaustedPool: outcome.exhaustedPool,
        uncertainEffects: outcome.uncertainEffects,
        checkpointRevision: outcome.checkpointRevision,
        coordinatorSwitched: false
      }
    }
  }
  if (outcome.kind === 'paused_no_safe_candidate') {
    return {
      subject: `Worker recovery paused: no safe candidate after ${outcome.exhaustedPool.poolId} exhausted`,
      body: [
        `Quota pool ${outcome.exhaustedPool.poolId} exhausted.`,
        outcome.message,
        ...outcome.skippedCandidates.map(
          (c) =>
            `- skipped ${formatCandidateLabel(c)} (pool ${c.quotaPool}): ${c.reason}${c.detail ? ` (${c.detail})` : ''}`
        ),
        `Checkpoint rev ${outcome.checkpointRevision} is saved for inspection, pool reactivation, or manual coordinator handoff.`,
        'Coordinating bot was not switched.'
      ].join('\n'),
      facts: {
        recoveryKind: outcome.kind,
        exhaustedPool: outcome.exhaustedPool,
        skippedCandidates: outcome.skippedCandidates,
        checkpointRevision: outcome.checkpointRevision,
        coordinatorSwitched: false
      }
    }
  }
  return null
}
