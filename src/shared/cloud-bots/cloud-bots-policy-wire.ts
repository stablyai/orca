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

/**
 * The environment (a Cloud project) the bot boots. Without `secretGrants` its build must have no secret
 * env vars (`environment_has_secrets`). `secretGrants` (the bot's grants, D5): names of the project's
 * shared variables the bot's workers get; a build made with build-stage secrets runs only when every one is
 * granted. Optional and additive: absent is today's policy.
 */
export const PolicyEnvironment = z.strictObject({
  environmentId: z.string().min(1).max(128),
  buildId: z.string().min(1).max(128).nullable(),
  machineSize: MachineSize,
  secretGrants: z
    .array(z.string().regex(/^[A-Z_][A-Z0-9_]{0,127}$/))
    .max(100)
    .optional(),
  /**
   * The team MCP servers the bot's workers may call (ids of the team's Orca Cloud MCP servers, each
   * covering every project or this one). Explicit and off by default: a bot gets no MCP server it isn't
   * given, never a member's own, and each one is re-checked live at every boot and call. Optional and
   * additive: absent is today's policy.
   */
  mcpServerIds: z
    .array(z.string().regex(/^mcp_[0-9a-f]{20}$/))
    .max(20)
    .optional()
})

/** The agent CLI the bot runs; it must equal an agent-login payer's `agent` (DESIGN 13.20). */
export const PolicyHarness = z.strictObject({
  agent: z.enum(['claude', 'codex']),
  model: z.string().min(1).max(128),
  effort: z.enum(['low', 'medium', 'high']).optional()
})

export const AGENT_LOGIN_AGENTS = ['claude', 'codex'] as const
export const AgentLoginAgent = z.enum(AGENT_LOGIN_AGENTS)

/**
 * Who pays for model calls (DESIGN 6.5.1). The default is a member's linked agent login, held by
 * the bot's credential holder (set through the agent-login routes, never in a policy). A team key
 * lives in the bot secret scope. Both are swapped at egress; neither ever substitutes for the other.
 */
export const PolicyPayer = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('agent_login'), agent: AgentLoginAgent }),
  z.strictObject({
    kind: z.literal('bot_secret'),
    secretName: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/)
  })
])

export const PolicyEgress = z.strictObject({
  preset: z.literal('bot-default'),
  extraHosts: z.array(z.string().min(1).max(253)).max(32)
})

/** Team-configurable caps (DESIGN 13.7): the defaults and the most a policy may ask for. */
export const POLICY_BUDGET_DEFAULTS = { maxConcurrentWorkers: 2, maxTasksPerRun: 6 } as const
export const POLICY_BUDGET_MAXIMA = { maxConcurrentWorkers: 8, maxTasksPerRun: 16 } as const

export const PolicyBudgets = z.strictObject({
  runMaxComputeMin: z
    .number()
    .int()
    .positive()
    .max(24 * 60),
  /** USD caps apply to `bot_secret` payers only; an agent login is bounded by runtime and task caps. */
  runMaxModelUsd: z.number().positive().max(10_000).optional(),
  botDailyModelUsd: z.number().positive().max(100_000).optional(),
  /** Team-configurable up to the maximum; also bounded at dispatch. */
  maxConcurrentWorkers: z
    .number()
    .int()
    .min(1)
    .max(POLICY_BUDGET_MAXIMA.maxConcurrentWorkers)
    .default(POLICY_BUDGET_DEFAULTS.maxConcurrentWorkers),
  maxTasksPerRun: z
    .number()
    .int()
    .min(1)
    .max(POLICY_BUDGET_MAXIMA.maxTasksPerRun)
    .default(POLICY_BUDGET_DEFAULTS.maxTasksPerRun)
})

/**
 * How a settled task's work reaches GitHub (DESIGN 7). Defaults: `auto` (the bot opens the PR with
 * no Orca click), a `draft` PR, no standing merge. Merges are broker-owned intents (DESIGN 7.6): a
 * standing intent for the listed bases (`when_ready`), or one asked for in chat by someone holding
 * `merge` (`allowChatIntents`), or the merge route. They never bypass branch protection. Turning a
 * standing merge on needs the `merge_policy` setup step and a GitHub repo admin
 * (`409 merge_policy_unmet`).
 */
export const PublishMode = z.enum(['auto', 'approval_required'])
export const PrState = z.enum(['draft', 'ready'])
export const MergeStanding = z.enum(['off', 'when_ready'])
export const MergeMethod = z.enum(['squash', 'merge', 'rebase'])
export const PublishPolicyInput = z.strictObject({
  mode: PublishMode,
  prState: PrState,
  merge: z.strictObject({
    standing: MergeStanding,
    /** Base branches a standing intent applies to. */
    bases: z.array(z.string().min(1).max(255)).max(20),
    method: MergeMethod,
    allowChatIntents: z.boolean()
  }),
  /** Post-launch: enforced as the required check `orca/approval` (DESIGN 7.5). */
  requireDifferentApprover: z.boolean()
})
export type PublishPolicyInput = z.infer<typeof PublishPolicyInput>

/** The most repos one bot may be bound to (Sandbox Control's MAX_PROJECT_REPOS). */
export const MAX_POLICY_REPOS = 10

/** What a client sends: the editable part of a policy revision. */
export const PolicyInput = z.strictObject({
  instructions: z.string().max(32_000),
  repo: PolicyRepo,
  /**
   * A bot bound to several repositories of its Cloud project (`environment`): the approved subset, its
   * anchor `repo` first, every one in the same GitHub installation and with a different name. A task's
   * workers get exactly these repos, each in its own folder, and every repo a task changes gets its own
   * PR. Optional and additive: absent is a one-repo bot. Accepted only where the server advertises
   * `multi-repo`.
   */
  repos: z
    .array(PolicyRepo)
    .max(MAX_POLICY_REPOS)
    // `[]` turns a multi-repo bot back into a one-repo bot; a PATCH that leaves `repos` out keeps them.
    .refine((repos) => repos.length !== 1, 'a multi-repo bot names at least two repositories')
    .optional(),
  environment: PolicyEnvironment,
  harness: PolicyHarness,
  payer: PolicyPayer,
  egress: PolicyEgress,
  budgets: PolicyBudgets,
  /** Absent: the server's default publish policy. */
  publish: PublishPolicyInput.optional(),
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
  /** A multi-repo bot's approved repos, anchor first; absent for a one-repo bot. */
  repos: z
    .array(
      z.looseObject({
        githubRepoId: z.number(),
        fullName: z.string(),
        installationId: z.number(),
        baseBranch: z.string()
      })
    )
    .optional(),
  environment: z.looseObject({
    environmentId: z.string(),
    buildId: z.string().nullable(),
    machineSize: openEnum(['standard', 'large']),
    secretGrants: z.array(z.string()).optional(),
    mcpServerIds: z.array(z.string()).optional()
  }),
  harness: z.looseObject({ agent: z.string(), model: z.string(), effort: z.string().optional() }),
  payer: z.looseObject({
    kind: openEnum(['agent_login', 'bot_secret']),
    agent: openEnum(AGENT_LOGIN_AGENTS).optional(),
    secretName: z.string().optional()
  }),
  /** At launch: empty, or the team key's name for a `bot_secret` payer (DESIGN 6.5). */
  secretNames: z.array(z.string()),
  egress: z.looseObject({ preset: z.string(), extraHosts: z.array(z.string()) }),
  budgets: z.looseObject({
    runMaxComputeMin: z.number(),
    runMaxModelUsd: z.number().optional(),
    botDailyModelUsd: z.number().optional(),
    maxConcurrentWorkers: z.number(),
    maxTasksPerRun: z.number()
  }),
  /** `PublishPolicy` (DESIGN 7.1). */
  publish: z.looseObject({
    mode: openEnum(['auto', 'approval_required']),
    prState: openEnum(['draft', 'ready']),
    merge: z.looseObject({
      standing: openEnum(['off', 'when_ready']),
      bases: z.array(z.string()),
      method: openEnum(['squash', 'merge', 'rebase']),
      allowChatIntents: z.boolean(),
      /** Who turned merge on, and when: set by the server, never by a client. */
      enabledByUserId: UserId.nullable().optional(),
      enabledAt: EpochMs.nullable().optional()
    }),
    requireDifferentApprover: z.boolean(),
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
