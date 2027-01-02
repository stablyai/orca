import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { OptionalFiniteNumber, OptionalString, requiredString } from '../rpc-param-primitives'
import {
  CrossStoreParentRefSchema,
  WorkspaceBotOwnerSchema
} from '../workspaces/cross-store-parent-params'
import { WorkerAccountGrantRef } from '../../orchestration/worker-accounts/worker-account-grant'
import { WorkerReviewPolicy } from '../../orchestration/worker-accounts/worker-review-policy'
import { HOST_CAPABILITIES } from '../../orchestration/hosts/host-fleet-role-contract'

export const OptionalWorkerLaunchPreference = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(512)
    .refine((value) => value === value.trim(), 'Surrounding whitespace is invalid')
    .optional()
)

export const WorkerStartParams = lazyZodSchema(() =>
  z
    .object({
      task: OptionalString,
      spec: OptionalString,
      taskTitle: OptionalString,
      /** Only from the paired Orca coordinating this Run: its Task's display name. */
      taskDisplayName: OptionalString,
      deps: OptionalString,
      parent: OptionalString,
      on: OptionalString,
      /** What placement by selector needs: light work may run on the coordinator, heavy never does. */
      weight: z.enum(['light', 'heavy']).optional(),
      /** What the work is expected to use (arch §8.9); defaults by weight. */
      profile: z.enum(['light', 'agent', 'heavy', 'typecheck']).optional(),
      /** Exact needs overriding the profile's, in MiB. */
      ramMib: z.number().int().min(64).max(1_048_576).optional(),
      diskMib: z.number().int().min(0).max(16_777_216).optional(),
      /** CPUs the work needs; sizes its pod on an on-demand pool. */
      cpu: z.number().positive().max(256).optional(),
      /** What the host must offer beyond room, e.g. computer-use. */
      needs: z.array(z.enum(HOST_CAPABILITIES)).max(8).optional(),
      /** A spread plan's host for this start: taken when it still fits, else the next best. */
      prefer: OptionalString,
      /** Attach to this worker's Dispatch (arch §10): start on its host, on its worktree (a reviewer
       *  on a snapshot of it), whatever --on would pick. */
      with: OptionalString,
      /** What an attached agent may change: peer (default), tester or reviewer. */
      role: z.enum(['peer', 'tester', 'reviewer']).optional(),
      /** An attached agent keeps running when the worker it is attached to ends. */
      keep: z.boolean().optional(),
      /** Only from the Orca coordinating this Run: a reviewer or tester of a worker on another host,
       *  started in the review worktree its coordinator shared here (`worktree` names it). */
      attachedCopy: z
        .object({
          role: z.enum(['tester', 'reviewer']),
          parentDispatchId: z.string().min(1).max(128),
          commit: z.string().min(1).max(64),
          path: z.string().min(1).max(4096),
          repo: z.string().min(1).max(4096),
          ref: z.string().min(1).max(512)
        })
        .optional(),
      /** How long a start on a full pool waits for room (ms, up to 10 min); refused at once without. */
      queueMs: z.number().int().min(0).max(600_000).optional(),
      run: OptionalString,
      from: requiredString('Missing --from'),
      worktree: OptionalString,
      name: OptionalString,
      repo: OptionalString,
      baseBranch: OptionalString,
      displayName: OptionalString,
      comment: OptionalString,
      setup: z.enum(['run', 'skip', 'inherit']).optional(),
      terminal: OptionalString,
      agent: OptionalString,
      model: OptionalWorkerLaunchPreference,
      effort: OptionalWorkerLaunchPreference,
      retryOf: OptionalString,
      /** `--account <id|selected|spread>`: the saved Claude or Codex account this worker runs on. */
      account: OptionalString,
      /** Only from the paired Orca coordinating this Run: the login it put here for this worker. */
      accountGrant: WorkerAccountGrantRef.optional(),
      /** Only from the paired Orca coordinating this Run: the review policy for this worker's
       *  workspace and the review grants it put here (§7.8). */
      review: WorkerReviewPolicy.optional(),
      timeoutMs: OptionalFiniteNumber,
      devMode: z.boolean().optional(),
      /** What the creator started this worker for (`bot-item:<uid>`), checked by its owner before the
       *  start and kept on the Dispatch; opaque to orchestration. */
      origin: OptionalString,
      /** The question this worker is started to answer (`--for <message id>`), linked when the caller
       *  took it or reads the mailbox it sits in; otherwise the start goes ahead unlinked. */
      forQuestion: OptionalString,
      /** Only from the paired Orca coordinating this Run: its own ID for the Task this start creates or reopens. */
      adoptTaskId: OptionalString,
      /** Only from the paired Orca coordinating this Run: its own workspace, the parent of a new-child here. */
      crossStoreParent: CrossStoreParentRefSchema.optional(),
      /** Only from the paired Orca coordinating this Run: the bot owning this worker's workspace. */
      botOwner: WorkspaceBotOwnerSchema.optional(),
      /** Only from the paired Orca coordinating this Run: the start is in a chat lineage there, so it and
       *  the workers it starts start as chats here too. */
      chatLineage: z.literal(true).optional(),
      /** Continue a worker from its archived turn (a move or a resume after its host was lost): the
       *  archive's Task, Dispatch and the home's move generation for this placement. */
      resumeFrom: z
        .object({
          taskId: z.string().min(1),
          dispatchId: z.string().min(1),
          generation: z.number().int().nonnegative()
        })
        .optional(),
      /** Only from the paired Orca coordinating this Run: the worker's bot doesn't work as anybody here. */
      withoutGitHub: z.literal(true).optional()
    })
    .superRefine((params, ctx) => {
      if (!params.task && !params.spec) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['task'],
          message: 'Missing --task or --spec'
        })
      }
      if (params.task && params.spec) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['spec'],
          message: '--task and --spec are mutually exclusive'
        })
      }
      // spec creates a new Task, so retryOf cannot refer to a prior Dispatch for it.
      if (params.retryOf && params.spec) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['retryOf'],
          message:
            '--retry-of needs --task <task_id> naming the failed Task; --spec creates a new one'
        })
      }
    })
)
