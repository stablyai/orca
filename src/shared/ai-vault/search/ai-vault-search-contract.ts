import { resolveSessionSearchLimit, SESSION_SEARCH_LIMIT_MAX } from './ai-vault-search-limit'
import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { AiVaultSessionAccountHomeSchema } from '../contracts/ai-vault-session-account-home'
import { AiVaultSessionMovedToSchema } from '../contracts/ai-vault-session-moved-to'
import { AiVaultAgentSchema } from '../contracts/ai-vault-agent-schema'
import { AI_VAULT_SCOPE_PATHS_MAX_COUNT, AI_VAULT_SEARCH_SORTS } from '../contracts/ai-vault-types'
import { AiVaultSearchScopeIdentitySchema } from './ai-vault-search-scope'
import {
  AI_VAULT_SEARCH_NAMED_SESSIONS_MAX,
  AI_VAULT_TITLE_FIT
} from './ai-vault-search-title-match'

// Hosts compare `since` as text against UTC `toISOString()` timestamps, which keep
// milliseconds only; a dropped sub-millisecond remainder rounds up so no earlier session gets in.
function sinceAsStoredInstant(since: string): string {
  const subMillisecond = /\.\d{3}(\d+)/.exec(since)?.[1] ?? ''
  const cutoffMs = Date.parse(since) + (/[1-9]/.test(subMillisecond) ? 1 : 0)
  return new Date(cutoffMs).toISOString()
}

export const AiVaultSearchFiltersSchema = lazyZodSchema(() =>
  z.object({
    agents: z.array(AiVaultAgentSchema).optional(),
    scopePaths: z.array(z.string().min(1).max(4096)).max(AI_VAULT_SCOPE_PATHS_MAX_COUNT).optional(),
    since: z.string().datetime({ offset: true }).transform(sinceAsStoredInstant).optional(),
    sort: z.enum(AI_VAULT_SEARCH_SORTS).optional()
  })
)

// Strip unknown fields so legacy tier/refresh are accepted without affecting the query.
export const AiVaultSearchRequestSchema = lazyZodSchema(() =>
  z
    .object({
      query: z.string(),
      scope: z.enum(['conversation', 'all']).optional(),
      freshness: z.enum(['indexed', 'wait-until-current']).optional(),
      limit: z.number().optional().transform(resolveSessionSearchLimit),
      cursor: z.string().optional(),
      filters: AiVaultSearchFiltersSchema.optional(),
      supportedAgents: z.array(z.string()).optional(),
      supportsQoderHistory: z.boolean().optional(),
      supportsJcodeHistory: z.boolean().optional(),
      supportsCustomAcpHistory: z.boolean().optional(),
      /** Scope by identity, resolved into paths by whichever host answers. */
      within: AiVaultSearchScopeIdentitySchema.optional(),
      /** Sessions the caller knows by a matching name the index cannot see; older hosts ignore it. */
      namedSessions: z
        .array(
          z.object({
            agent: z.string().min(1).max(64),
            sessionId: z.string().min(1).max(512),
            /** How closely the name fits the query; older hosts drop it and grade the name as words anywhere. */
            fit: z.literal(Object.values(AI_VAULT_TITLE_FIT)).optional()
          })
        )
        .max(AI_VAULT_SEARCH_NAMED_SESSIONS_MAX)
        .optional(),
      /** False searches message text only; a caller that matches names itself sends it. */
      titles: z.boolean().optional(),
      debug: z.boolean().optional()
    })
    // Refuse intersecting scopes instead of guessing and widening; neither scope still means all sessions.
    .refine(
      (request) => request.within === undefined || (request.filters?.scopePaths ?? []).length === 0,
      { message: 'A search carries either a scope identity or explicit scope paths, not both' }
    )
)

export const AiVaultSearchSourceSchema = lazyZodSchema(() =>
  z.object({
    presence: z.enum(['present', 'unverifiable', 'missing']),
    filePath: z.string().optional(),
    codexHome: z.string().optional()
  })
)
export const AiVaultSearchEvidenceSchema = lazyZodSchema(() =>
  z.object({
    snippet: z.string(),
    role: z.enum(['user', 'assistant', 'tool', 'system', 'unknown']),
    timestamp: z.string().nullable()
  })
)
// Older hosts may omit attribution; the desktop stamps remote answers.
const executionHostIdSchema = lazyZodSchema(() => z.string().min(1))

export const AiVaultSearchHitSchema = lazyZodSchema(() =>
  z
    .object({
      accountHome: AiVaultSessionAccountHomeSchema,
      accountWslDistro: z.string().nullable().optional().catch(undefined),
      agent: AiVaultAgentSchema,
      executionHostId: executionHostIdSchema.optional(),
      sessionId: z.string(),
      title: z.string(),
      cwd: z.string().nullable(),
      movedTo: AiVaultSessionMovedToSchema,
      branch: z.string().nullable(),
      /** Only inside the host, which strips it before answering. */
      createdAt: z.string().nullable().optional(),
      updatedAt: z.string().nullable(),
      subagentSource: z.enum(['orca', 'codex']).optional(),
      messageCount: z.number().int().nonnegative(),
      score: z.number(),
      source: AiVaultSearchSourceSchema,
      evidence: AiVaultSearchEvidenceSchema.nullable(),
      resumeCommand: z.string().optional(),
      /** The native chat owning this transcript, from the indexing host; older hosts omit it. */
      structuredSession: z
        .object({
          sessionId: z.string().min(1).max(512),
          workspaceId: z.string().min(1).max(512),
          agent: z.string().optional().catch(undefined)
        })
        .optional()
    })
    .refine((hit) => hit.source.presence === 'present' || hit.resumeCommand === undefined, {
      message: 'Only present sources may have a resume command'
    })
)
export const AiVaultSearchPageSchema = lazyZodSchema(() =>
  z.object({
    cursor: z.string().nullable(),
    hasMore: z.boolean()
  })
)
export const AiVaultSearchTruncationSchema = lazyZodSchema(() =>
  z.object({
    candidates: z.boolean(),
    snippets: z.number().int().nonnegative(),
    query: z.boolean(),
    freshness: z.boolean()
  })
)
/** Desktop-only additive per-host results for all-computers merges; hosts never publish this and older readers drop it. */
export const AiVaultSearchHostOutcomeSchema = lazyZodSchema(() =>
  z.object({
    executionHostId: executionHostIdSchema,
    outcome: z.enum([
      'searched',
      'stale',
      'disabled',
      'not-ready',
      'no-service',
      'unreachable',
      // This host does not know the workspace or project the scope named.
      'scope-unknown',
      'unsupported-agent'
    ])
  })
)
const routeSchema = lazyZodSchema(() =>
  z.enum(['phrase', 'and', 'or', 'typo+phrase', 'typo+and', 'typo+or'])
)
export const AiVaultSearchPlannerReportSchema = lazyZodSchema(() =>
  z.object({
    route: routeSchema,
    repairedTerms: z.array(z.string()).optional(),
    scope: z.enum(['conversation', 'all'])
  })
)
export const AiVaultSearchDebugSchema = lazyZodSchema(() =>
  z.object({
    route: routeSchema,
    repairedTerms: z.array(z.string()).optional(),
    plannerReport: AiVaultSearchPlannerReportSchema
  })
)
export const AiVaultSearchResponseSchema = lazyZodSchema(() =>
  z.discriminatedUnion('kind', [
    z.object({
      kind: z.literal('results'),
      hits: z.array(AiVaultSearchHitSchema).max(SESSION_SEARCH_LIMIT_MAX),
      page: AiVaultSearchPageSchema,
      generation: z.number().int().nonnegative(),
      truncated: AiVaultSearchTruncationSchema,
      durationMs: z.number().nonnegative(),
      debug: AiVaultSearchDebugSchema.optional(),
      hosts: z.array(AiVaultSearchHostOutcomeSchema).optional()
    }),
    z.object({
      kind: z.literal('stale-cursor'),
      generation: z.number().int().nonnegative(),
      expectedGeneration: z.number().int().nonnegative().optional()
    }),
    z.object({ kind: z.literal('malformed-cursor') }),
    z.object({
      kind: z.literal('unavailable'),
      // scope-unknown answers only within requests, which older clients cannot send, so they never receive an unknown reason.
      reason: z.enum(['disabled', 'not-ready', 'no-service', 'scope-unknown', 'unsupported-agent'])
    })
  ])
)
export const AiVaultSearchStatusRequestSchema = lazyZodSchema(() => z.object({}))
/** Consent flip for one host's index. Answered with that host's status after the change is applied. */
export const AiVaultSetSearchEnabledParamsSchema = lazyZodSchema(() =>
  z.object({ enabled: z.boolean() })
)
export const AiVaultSearchStatusSchema = lazyZodSchema(() =>
  z.object({
    // Strings keep a future host's larger catalog readable by this client.
    supportedAgents: z.array(z.string()).optional(),
    supportsQoderHistory: z.boolean().optional(),
    supportsJcodeHistory: z.boolean().optional(),
    supportsCustomAcpHistory: z.boolean().optional(),
    enabled: z.boolean(),
    phase: z.enum(['idle', 'indexing', 'current', 'degraded', 'closed']),
    filesIndexed: z.number().int().nonnegative(),
    filesDue: z.number().int().nonnegative(),
    filesFailed: z.number().int().nonnegative(),
    // Optional: a host that predates this field degrades to a session count only.
    messagesIndexed: z.number().int().nonnegative().optional(),
    // `root` is a host path, withheld over the relay; the array length is the count.
    degradedRoots: z.array(z.object({ root: z.string().optional(), reason: z.string() })),
    lastReconcileAt: z.number().nullable(),
    lastSweepCompletedAt: z.number().nullable(),
    // Older hosts omit breakdowns; missing means no breakdown, never zero counts.
    sessionsByAgent: z.record(z.string(), z.number().int().nonnegative()).optional(),
    generation: z.number().int().nonnegative()
  })
)
