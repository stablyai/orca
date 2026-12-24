import { z } from 'zod'
import { lazyZodSchema } from '../schema/lazy-zod-schema'
import { STANDING_ROLES } from './standing-roles'
import {
  known,
  QuiboTicketFactsSchema,
  QuiboTicketLastRunSchema,
  QuiboTicketPlaceSchema,
  QuiboTicketPullRequestSchema
} from './ticket-facts-schema'

export const QuiboOrgSummarySchema = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    // Survives a rename, unlike `id`. Null when it cannot be read; older hosts do not send it.
    stableId: z.string().nullish(),
    name: z.string(),
    initials: z.string(),
    engineUrl: z.string(),
    online: z.boolean(),
    needsYouCount: z.number(),
    // Changes with the items behind the count; older hosts do not send it.
    needsYouMarker: z.string().optional(),
    openTasksCount: z.number(),
    runningAgentsCount: z.number(),
    // Agents that hold a ticket but wait for a person; older hosts count them as running.
    waitingAgentsCount: z.number().optional(),
    error: z.string().nullable()
  })
)

export const QuiboEngineTicketSchema = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    number: z.number(),
    cardId: z.string(),
    title: z.string(),
    body: z.string(),
    status: z.string(),
    reason: z.string().nullable(),
    workflowName: z.string().nullable(),
    /** A person has to press Launch first. Older engines and hosts do not send it. */
    awaitingLaunch: z.boolean().optional(),
    /** The organisation's own work, never sent to Notion. Older engines and hosts do not send it. */
    internal: z.boolean().optional(),
    /** Who an internal ticket is for; null when it says nobody this app knows. */
    assignedTo: known(z.enum(STANDING_ROLES)).optional(),
    /** The same on tickets linked to each other. Older engines and hosts do not send it. */
    groupId: z.string().optional(),
    /** The app a linked ticket is for. */
    appName: z.string().optional(),
    // Older hosts do not send it.
    createdAt: z.string().optional(),
    updatedAt: z.string(),
    // Older engines and hosts do not send it.
    facts: QuiboTicketFactsSchema.nullish().catch(null),
    // Older engines and hosts do not send these. A null `lastRun` means no agent ever took it.
    pullRequest: QuiboTicketPullRequestSchema.nullish().catch(undefined),
    lastRun: QuiboTicketLastRunSchema.nullish().catch(undefined),
    place: QuiboTicketPlaceSchema.nullish().catch(undefined)
  })
)

export const QuiboApprovalItemSchema = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    ticketId: z.string(),
    cardId: z.string(),
    ticketTitle: z.string(),
    kind: z.string(),
    summary: z.string(),
    createdAt: z.string(),
    status: z.string(),
    canDecide: z.boolean()
  })
)

export const QuiboAgentClaimSchema = lazyZodSchema(() =>
  z.object({
    ticketId: z.string(),
    cardId: z.string(),
    ticketTitle: z.string(),
    machineId: z.string(),
    machineName: z.string(),
    role: z.string().nullable(),
    claimedAt: z.string(),
    expiresAt: z.string(),
    status: z.string()
  })
)

export const QuiboMachineSummarySchema = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    name: z.string(),
    // Older hosts do not send it.
    kind: z.enum(['computer', 'cloud']).nullish().catch(null),
    runAgents: z.boolean(),
    lastSeenAt: z.string().nullable(),
    online: z.boolean(),
    /** Its app never opened this organisation, which is not the same as being switched off. */
    neverConnected: z.boolean().optional(),
    // Null when the engine reports none; missing from older hosts.
    maxConcurrent: z.number().nullable().optional(),
    blockedReason: z.string().nullable().optional()
  })
)

export const QuiboProjectSummarySchema = lazyZodSchema(() =>
  z.object({
    id: z.string(),
    name: z.string(),
    branch: z.string().nullable(),
    liveSessions: z.number(),
    // `remote` is `host/path`, never a URL that could hold a token. Older hosts do not send it.
    repo: z.object({ remote: z.string().nullable(), path: z.string().nullable() }).optional()
  })
)

export const QuiboOrgSnapshotSchema = lazyZodSchema(() =>
  z.object({
    org: QuiboOrgSummarySchema,
    online: z.boolean(),
    error: z.string().nullable(),
    actorKind: z.string().nullable(),
    // Older hosts do not send it.
    actorRole: z.string().nullish(),
    /** This computer in the engine's list, whatever name it has there. Older hosts do not send it. */
    actorMachineId: z.string().nullish(),
    notionConnected: z.boolean(),
    notionDataSourceName: z.string().nullable(),
    tickets: z.array(QuiboEngineTicketSchema),
    approvals: z.array(QuiboApprovalItemSchema),
    claims: z.array(QuiboAgentClaimSchema),
    machines: z.array(QuiboMachineSummarySchema),
    projects: z.array(QuiboProjectSummarySchema),
    // Lists that are empty because reading them failed; older hosts do not send it.
    unread: z.array(z.string()).optional(),
    /** The engine can keep internal tickets. Older hosts do not send it, and cannot make one. */
    internalTickets: z.boolean().optional(),
    syncedAt: z.string()
  })
)

export const QuiboTopProcessSchema = lazyZodSchema(() =>
  z.object({
    pid: z.number(),
    command: z.string(),
    cpuPercent: z.number(),
    memPercent: z.number()
  })
)

export const QuiboMachineHealthSchema = lazyZodSchema(() =>
  z.object({
    hostname: z.string(),
    /** Host of the first organisation's engine, which is not always this computer. */
    address: z.string().nullable(),
    cpuPercent: z.number(),
    memoryUsedGb: z.number(),
    memoryTotalGb: z.number(),
    memoryFreeGb: z.number(),
    memoryFreePercent: z.number(),
    workerSlotsActive: z.number(),
    // Older hosts do not send it.
    workerSlotsWaiting: z.number().optional(),
    workerSlotsMax: z.number(),
    engineOnline: z.boolean(),
    notionConnected: z.boolean(),
    loadAvg1m: z.number().optional(),
    loadAvg5m: z.number().optional(),
    loadAvg15m: z.number().optional(),
    uptimeSeconds: z.number().optional(),
    diskUsedGb: z.number().optional(),
    diskTotalGb: z.number().optional(),
    diskFreeGb: z.number().optional(),
    swapUsedGb: z.number().optional(),
    swapTotalGb: z.number().optional(),
    topProcesses: z.array(QuiboTopProcessSchema).optional()
  })
)

export const QuiboActionResultSchema = lazyZodSchema(() =>
  z.object({
    ok: z.boolean(),
    error: z.string().optional()
  })
)

const QuiboUsageGroupsSchema = lazyZodSchema(() =>
  z.array(
    z.object({
      /** Ticket id, model, agent, or the week's Monday in UTC (YYYY-MM-DD). Null for an unknown model. */
      key: z.string().nullable(),
      sessions: z.number(),
      /** Sessions the numbers below leave out, in whole or in part. */
      unknownSessions: z.number(),
      /** Null, never 0, when no session in the group has a known value. */
      tokens: z
        .object({
          input: z.number(),
          output: z.number(),
          cacheRead: z.number(),
          cacheWrite: z.number()
        })
        .nullable(),
      cost: z.number().nullable()
    })
  )
)

/** One grouping as the engine returns it. */
export const QuiboEngineUsageSchema = lazyZodSchema(() =>
  z.object({ currency: z.literal('USD'), totals: QuiboUsageGroupsSchema })
)

export const QuiboUsageReportSchema = lazyZodSchema(() =>
  z.discriminatedUnion('status', [
    z.object({
      status: z.literal('ready'),
      currency: z.literal('USD'),
      ticket: QuiboUsageGroupsSchema,
      agent: QuiboUsageGroupsSchema,
      model: QuiboUsageGroupsSchema,
      week: QuiboUsageGroupsSchema
    }),
    /** The engine or the computer does not have this call yet. */
    z.object({ status: z.literal('needs-update'), part: z.enum(['engine', 'computer']) }),
    z.object({ status: z.literal('unavailable'), error: z.string() })
  ])
)

/** How well a merged change follows its ticket. Its texts come from a model that read untrusted text. */
export const QuiboTicketEvaluationSchema = lazyZodSchema(() =>
  z.object({
    /** From 0 to 1. Null when no requirement could be told. */
    score: z.number().min(0).max(1).nullable(),
    requirements: z.array(
      z.object({
        requirement: z.string(),
        verdict: z.enum(['met', 'partly', 'not-met', 'cannot-tell']),
        evidence: z.string()
      })
    ),
    summary: z.string(),
    prNumber: z.number(),
    commitSha: z.string(),
    model: z.string().nullable(),
    costUsd: z.number().nullable(),
    partial: z.boolean(),
    evaluatedAt: z.string()
  })
)

const QuiboEvaluationRunSchema = lazyZodSchema(() =>
  z.discriminatedUnion('status', [
    z.object({ status: z.literal('running'), at: z.string() }),
    z.object({ status: z.enum(['failed', 'over-budget']), at: z.string(), reason: z.string() })
  ])
)

/** What the engine recorded about each done ticket, newest first. Null is unknown. */
export const QuiboTicketOutcomesSchema = lazyZodSchema(() =>
  z.array(
    z.object({
      ticketId: z.string(),
      closedAt: z.string(),
      startedAt: known(z.string()),
      facts: QuiboTicketFactsSchema.nullable(),
      /** Empty when no session was recorded. */
      agents: z.array(z.string()),
      models: z.array(z.string().nullable()),
      sessions: z.number(),
      /** Sessions the cost leaves out, in whole or in part. */
      unknownSessions: z.number(),
      costUsd: z.number().nullable(),
      /** Null when never evaluated. Missing from an engine or host that cannot evaluate yet. */
      evaluation: QuiboTicketEvaluationSchema.nullish().catch(undefined),
      /** The last attempt, when it has no result. */
      evaluationRun: QuiboEvaluationRunSchema.nullish().catch(null)
    })
  )
)

export const QuiboEvalsReportSchema = lazyZodSchema(() =>
  z.discriminatedUnion('status', [
    z.object({ status: z.literal('ready'), tickets: QuiboTicketOutcomesSchema }),
    z.object({ status: z.literal('needs-update'), part: z.enum(['engine', 'computer']) }),
    z.object({ status: z.literal('unavailable'), error: z.string() })
  ])
)

export const QuiboRepeatedFailuresSchema = lazyZodSchema(() =>
  z.array(
    z.object({
      ticketId: z.string(),
      failures: z.number(),
      lastFailedAt: z.string(),
      lastStep: z.string().nullable(),
      lastError: z.string().nullable()
    })
  )
)

export const QuiboFailureReportSchema = lazyZodSchema(() =>
  z.discriminatedUnion('status', [
    z.object({ status: z.literal('ready'), failures: QuiboRepeatedFailuresSchema }),
    /** The engine or the computer does not have this call yet. */
    z.object({ status: z.literal('needs-update'), part: z.enum(['engine', 'computer']) }),
    z.object({ status: z.literal('unavailable'), error: z.string() })
  ])
)

export const QuiboOrgMembersSchema = lazyZodSchema(() =>
  z.array(z.object({ id: z.string(), name: z.string(), role: z.string() }))
)

export const QuiboOrgWorkflowsSchema = lazyZodSchema(() =>
  z.array(
    z.object({
      name: z.string(),
      disabled: z.boolean().optional(),
      steps: z.array(
        z.object({
          name: z.string(),
          // A step without a kind is an agent's.
          kind: z.string().optional(),
          needsApproval: z.boolean().optional(),
          role: z.string().optional(),
          // The earlier step a rejected or failed one goes back to.
          returnsTo: z.string().optional(),
          verdict: z.boolean().optional(),
          passesOn: z.string().optional()
        })
      )
    })
  )
)

/** Who and what an engine knows, read-only. A null part could not be read or may not be seen. */
export const QuiboOrgDirectorySchema = lazyZodSchema(() =>
  z.discriminatedUnion('status', [
    z.object({
      status: z.literal('ready'),
      identity: z
        .object({
          name: z.string().nullable(),
          kind: z.string().nullable(),
          role: z.string().nullable()
        })
        .nullable(),
      members: QuiboOrgMembersSchema.nullable(),
      workflows: QuiboOrgWorkflowsSchema.nullable()
    }),
    /** The computer does not have this call yet. */
    z.object({ status: z.literal('needs-update') }),
    z.object({ status: z.literal('unavailable'), error: z.string() })
  ])
)
