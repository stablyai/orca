// C1: a cloud bot's policy, as a client edits it and as the server stores it (DESIGN 2.1
// cloud_bot_policy_revisions). Rules: see cloud-bots-wire.ts.
import * as z from 'zod'
import { EpochMs, MachineSize, UserId, openEnum } from './cloud-bots-wire-primitives'

// ---------------------------------------------------------------------------------------------
// Bot policy
// ---------------------------------------------------------------------------------------------

export const PolicyRepo = z.strictObject({
  githubRepoId: z.number().int().positive(),
  fullName: z.string().regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/),
  installationId: z.number().int().positive(),
  baseBranch: z.string().min(1).max(255)
})

/** The environment build must have no secret env vars (`environment_has_secrets`). */
export const PolicyEnvironment = z.strictObject({
  environmentId: z.string().min(1).max(128),
  buildId: z.string().min(1).max(128).nullable(),
  machineSize: MachineSize
})

export const PolicyHarness = z.strictObject({
  agent: z.literal('claude'),
  model: z.string().min(1).max(128),
  effort: z.enum(['low', 'medium', 'high']).optional()
})

/** The payer key lives in the bot secret scope and is swapped at egress (DESIGN 6.5). */
export const PolicyPayer = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('bot_secret'),
    secretName: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/)
  }),
  z.strictObject({ kind: z.literal('managed') })
])

export const PolicyEgress = z.strictObject({
  preset: z.literal('bot-default'),
  extraHosts: z.array(z.string().min(1).max(253)).max(32)
})

export const PolicyBudgets = z.strictObject({
  runMaxComputeMin: z
    .number()
    .int()
    .positive()
    .max(24 * 60),
  runMaxModelUsd: z.number().positive().max(10_000),
  botDailyModelUsd: z.number().positive().max(100_000),
  maxConcurrentWorkers: z.number().int().min(1).max(2),
  maxTasksPerRun: z.number().int().min(1).max(6)
})

/** What a client sends: the editable part of a policy revision. */
export const PolicyInput = z.strictObject({
  instructions: z.string().max(32_000),
  repo: PolicyRepo,
  environment: PolicyEnvironment,
  harness: PolicyHarness,
  payer: PolicyPayer,
  egress: PolicyEgress,
  budgets: PolicyBudgets,
  /** The policy's check command, run after the agent in every writer task (DESIGN 4.4.3 step 5). */
  checkCommand: z.string().max(2_000).optional()
})
export type PolicyInput = z.infer<typeof PolicyInput>

/** A stored policy revision, as the server returns it: the input plus server-fixed parts. */
export const PolicyView = z.looseObject({
  rev: z.number().int().positive(),
  instructions: z.string(),
  repo: z.looseObject({
    githubRepoId: z.number(),
    fullName: z.string(),
    installationId: z.number(),
    baseBranch: z.string()
  }),
  environment: z.looseObject({
    environmentId: z.string(),
    buildId: z.string().nullable(),
    machineSize: openEnum(['standard', 'large'])
  }),
  harness: z.looseObject({ agent: z.string(), model: z.string(), effort: z.string().optional() }),
  payer: z.looseObject({
    kind: openEnum(['bot_secret', 'managed']),
    secretName: z.string().optional()
  }),
  /** At launch, the payer only (DESIGN 6.5). */
  secretNames: z.array(z.string()),
  egress: z.looseObject({ preset: z.string(), extraHosts: z.array(z.string()) }),
  budgets: z.looseObject({
    runMaxComputeMin: z.number(),
    runMaxModelUsd: z.number(),
    botDailyModelUsd: z.number(),
    maxConcurrentWorkers: z.number(),
    maxTasksPerRun: z.number()
  }),
  publish: z.looseObject({
    target: openEnum(['draft_pr']),
    independentApprover: z.boolean(),
    workRefPrefix: z.string(),
    publishedRefPrefix: z.string()
  }),
  results: z.looseObject({ publicThread: openEnum(['status_and_link']) }),
  checkCommand: z.string().optional(),
  createdByUserId: UserId,
  createdAt: EpochMs,
  changeNote: z.string().nullable().optional()
})
export type PolicyView = z.infer<typeof PolicyView>
