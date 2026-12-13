// C1 additions after the freeze, all additive (DESIGN 13.6, 13.7). Rules: see cloud-bots-wire.ts.
// - GET /v1/cloud-bots/runs/:runId/board: the live swarm progress board (needs `inspect`).
// - GET /v1/cloud-bots/repo-options: the repos and environments a bot can be set up on.
import * as z from 'zod'
import { MergeIntentView } from './cloud-bots-merge-wire'
import { PublicationView, RUN_PHASES, TASK_STATES } from './cloud-bots-run-wire'
import { EpochMs, GitSha, TaskKey, WorkspaceId, openEnum } from './cloud-bots-wire-primitives'

export const RUN_BOARD_MAX_WAIT_MS = 25_000

// GET /v1/cloud-bots/runs/:runId/board?after=<version>&waitMs<=25000 (a long poll: answers when the
// run's board_version passes `after`, or at waitMs with the current board).
export const RunBoardQuery = z.strictObject({
  after: z.coerce.number().int().nonnegative().optional(),
  waitMs: z.coerce.number().int().min(0).max(RUN_BOARD_MAX_WAIT_MS).optional()
})

export const RunBoardTask = z.looseObject({
  taskKey: TaskKey,
  title: z.string(),
  kind: openEnum(['code', 'integration', 'readonly']),
  dependsOn: z.array(TaskKey),
  /** `base`, or the task whose accepted commit it starts from. */
  startFrom: z.union([z.literal('base'), z.looseObject({ task: TaskKey })]),
  state: openEnum(TASK_STATES),
  blockedReason: z.string().nullable().optional(),
  acceptedCommitSha: GitSha.nullable().optional(),
  workspaceId: WorkspaceId.nullable().optional(),
  attempt: z
    .looseObject({
      no: z.number().int().positive(),
      state: z.string(),
      startedAt: EpochMs.nullable().optional(),
      endedAt: EpochMs.nullable().optional(),
      sandboxState: z.string().nullable().optional()
    })
    .nullable()
    .optional()
})

export const RunBoard = z.looseObject({
  /** cloud_bot_runs.board_version: send back as `after`. */
  version: z.number().int().nonnegative(),
  phase: openEnum(RUN_PHASES),
  caps: z.looseObject({
    maxConcurrentWorkers: z.number().int().nonnegative(),
    active: z.number().int().nonnegative(),
    queued: z.number().int().nonnegative()
  }),
  tasks: z.array(RunBoardTask),
  integration: z
    .looseObject({ taskKey: TaskKey, state: openEnum(TASK_STATES) })
    .nullable()
    .optional(),
  publication: PublicationView.nullable().optional(),
  /** The active merge intent, if any. */
  merge: MergeIntentView.nullable().optional()
})
export type RunBoard = z.infer<typeof RunBoard>

// GET /v1/cloud-bots/repo-options. An environment with `hasSecrets` runs a bot only when the policy's
// `environment.secretGrants` cover every name in `secretNames` and the server counts grants
// (`secretGrants: true`); otherwise `environment_has_secrets`. `installUrl` is offered when the publisher
// App needs installing. Older servers send neither `secretNames` nor `secretGrants`.
export const ListRepoOptionsResponse = z.looseObject({
  repos: z.array(
    z.looseObject({
      githubRepoId: z.number().int().positive(),
      fullName: z.string(),
      installationId: z.number().int().positive(),
      defaultBranch: z.string(),
      environments: z.array(
        z.looseObject({
          environmentId: z.string(),
          name: z.string(),
          activeBuildId: z.string().nullable(),
          machineSize: openEnum(['standard', 'large']),
          hasSecrets: z.boolean(),
          secretNames: z.array(z.string()).optional()
        })
      )
    })
  ),
  installUrl: z.url().optional(),
  secretGrants: z.literal(true).optional()
})
