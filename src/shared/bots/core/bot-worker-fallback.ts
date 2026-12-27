import * as z from 'zod'
import { BOT_AGENTS } from './bot-agents'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  isPoolExhaustedAt,
  type WorkerQuotaPoolRecord
} from '../../orchestration/workers/worker-quota-recovery'

export const BOT_WORKER_FALLBACK_MAX_CANDIDATES = 16
export const BOT_WORKER_FALLBACK_POOL_ID_MAX_LENGTH = 64
const QUOTA_POOL_ID_PATTERN = /^[a-z0-9][a-z0-9._:-]{0,63}$/
const MODEL_ID_PATTERN = /^[a-zA-Z0-9_./:@#+[\]-]{1,256}$/
const EFFORT_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]{0,63}$/

export const QuotaPoolIdSchema = lazyZodSchema(() =>
  z
    .string()
    .trim()
    .toLowerCase()
    .min(1)
    .max(BOT_WORKER_FALLBACK_POOL_ID_MAX_LENGTH)
    .regex(
      QUOTA_POOL_ID_PATTERN,
      'Quota pool ids must start with a letter or digit and use only a-z, 0-9, ., _, :, or -'
    )
)

export const BotWorkerFallbackCandidateSchema = lazyZodSchema(() =>
  z
    .object({
      agent: z.enum(BOT_AGENTS),
      model: z.string().trim().regex(MODEL_ID_PATTERN, 'Invalid model id').optional(),
      effort: z.string().trim().regex(EFFORT_PATTERN, 'Invalid effort level').optional(),
      /** Owner-configured shared quota pool id. Omitted means an isolated pool for this agent. */
      quotaPool: QuotaPoolIdSchema.optional()
    })
    .strict()
)

export type BotWorkerFallbackCandidate = z.infer<typeof BotWorkerFallbackCandidateSchema>

export function workerCandidateKey(
  candidate: Pick<BotWorkerFallbackCandidate, 'model' | 'effort'> & { agent: string }
): string {
  return `${candidate.agent}\0${candidate.model ?? ''}\0${candidate.effort ?? ''}`
}

export const BotWorkerFallbackPolicySchema = lazyZodSchema(() =>
  z
    .object({
      enabled: z.boolean(),
      candidates: z
        .array(BotWorkerFallbackCandidateSchema)
        .max(BOT_WORKER_FALLBACK_MAX_CANDIDATES)
        .refine((candidates) => {
          const seen = new Set<string>()
          for (const candidate of candidates) {
            const key = workerCandidateKey(candidate)
            if (seen.has(key)) {
              return false
            }
            seen.add(key)
          }
          return true
        }, 'Duplicate worker fallback candidate')
    })
    .strict()
)

export type BotWorkerFallbackPolicy = z.infer<typeof BotWorkerFallbackPolicySchema>

export function resolveCandidateQuotaPool(
  candidate: Pick<BotWorkerFallbackCandidate, 'agent' | 'quotaPool'>
): string {
  return candidate.quotaPool ?? `agent:${candidate.agent}`
}

export function findCandidateQuotaPoolForWorker(
  policy: BotWorkerFallbackPolicy | undefined,
  agent: string,
  model?: string
): string {
  const candidates = policy?.candidates ?? []
  if (model !== undefined) {
    const exact = candidates.find(
      (candidate) => candidate.agent === agent && candidate.model === model
    )
    if (exact) {
      return resolveCandidateQuotaPool(exact)
    }
  }
  const agentDefault = candidates.find(
    (candidate) => candidate.agent === agent && candidate.model === undefined
  )
  if (agentDefault) {
    return resolveCandidateQuotaPool(agentDefault)
  }
  const sameAgent = candidates.find((candidate) => candidate.agent === agent)
  if (sameAgent) {
    return resolveCandidateQuotaPool(sameAgent)
  }
  return `agent:${agent}`
}

export type CandidateSkipReason = {
  agent: string
  model?: string
  effort?: string
  quotaPool: string
  reason: 'pool_exhausted' | 'agent_unavailable' | 'permission_incompatible' | 'same_candidate'
  detail?: string
}

export type CandidateSelectionResult =
  | {
      kind: 'selected'
      candidate: BotWorkerFallbackCandidate
      quotaPool: string
      skipped: CandidateSkipReason[]
    }
  | {
      kind: 'none'
      skipped: CandidateSkipReason[]
    }

export function selectNextWorkerFallbackCandidate(input: {
  policy: BotWorkerFallbackPolicy
  poolStates: ReadonlyMap<string, WorkerQuotaPoolRecord>
  now: number
  excludedPools?: ReadonlySet<string>
  currentCandidate?: { agent: string; model?: string; effort?: string }
  isAgentAvailable?: (candidate: BotWorkerFallbackCandidate) => boolean | string
  checkPermission?: (
    candidate: BotWorkerFallbackCandidate
  ) => { ok: true } | { ok: false; reason: string }
}): CandidateSelectionResult {
  const skipped: CandidateSkipReason[] = []
  const currentKey = input.currentCandidate ? workerCandidateKey(input.currentCandidate) : null
  for (const candidate of input.policy.candidates) {
    const quotaPool = resolveCandidateQuotaPool(candidate)
    const label = {
      agent: candidate.agent,
      ...(candidate.model ? { model: candidate.model } : {}),
      ...(candidate.effort ? { effort: candidate.effort } : {}),
      quotaPool
    }
    if (currentKey && workerCandidateKey(candidate) === currentKey) {
      skipped.push({ ...label, reason: 'same_candidate' })
      continue
    }
    if (
      input.excludedPools?.has(quotaPool) ||
      isPoolExhaustedAt(input.poolStates.get(quotaPool), input.now)
    ) {
      const state = input.poolStates.get(quotaPool)
      skipped.push({
        ...label,
        reason: 'pool_exhausted',
        ...(state?.resetsAt ? { detail: `resets at ${state.resetsAt}` } : {})
      })
      continue
    }
    if (input.isAgentAvailable) {
      const available = input.isAgentAvailable(candidate)
      if (available !== true) {
        skipped.push({
          ...label,
          reason: 'agent_unavailable',
          ...(typeof available === 'string' ? { detail: available } : {})
        })
        continue
      }
    }
    if (input.checkPermission) {
      const permission = input.checkPermission(candidate)
      if (!permission.ok) {
        skipped.push({ ...label, reason: 'permission_incompatible', detail: permission.reason })
        continue
      }
    }
    return { kind: 'selected', candidate, quotaPool, skipped }
  }
  return { kind: 'none', skipped }
}
