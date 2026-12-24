import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { OptionalFiniteNumber, OptionalString, requiredString } from '../rpc-param-primitives'
import { OptionalWorkerLaunchPreference } from './orchestration-worker-start-params'
import {
  CrossStoreParentRefSchema,
  WorkspaceBotOwnerSchema
} from '../workspaces/cross-store-parent-params'

export const FederationAttachStartParams = lazyZodSchema(() =>
  z.object({
    /** Omitted by v1.4.198 coordinators; the worker host then mints a stub home Run. */
    runId: OptionalString,
    dispatchId: requiredString('Missing Dispatch ID'),
    taskId: requiredString('Missing Task ID'),
    taskSpec: requiredString('Missing Task spec'),
    /** Titles the worker's terminal; omitted by older coordinators. */
    taskDisplayName: OptionalString,
    /** Depth stamped by the Run home; omitted by older clients and defaults to 1. */
    depth: z.number().int().min(1).optional(),
    protocolVersion: z.union([z.literal(1), z.literal(2), z.literal(3)]),
    worktree: requiredString('Missing remote worktree selector'),
    name: OptionalString,
    repo: OptionalString,
    baseBranch: OptionalString,
    displayName: OptionalString,
    displayNameKind: z.enum(['generated', 'user']).optional(),
    comment: OptionalString,
    setup: z.enum(['run', 'skip', 'inherit']).optional(),
    setupSource: z.enum(['explicit_request', 'orchestration_default']).optional(),
    terminal: OptionalString,
    agent: OptionalString,
    model: OptionalWorkerLaunchPreference,
    effort: OptionalWorkerLaunchPreference,
    /** The coordinator carried this preference from a bot or retried worker; settle it for this
     *  host's launch mode instead of treating it as an explicit --model. */
    inheritedLaunchPreferences: z.boolean().optional(),
    timeoutMs: OptionalFiniteNumber,
    devMode: z.boolean().optional(),
    /** The coordinator's workspace, for `--on <server> --worktree new-child`; sent only to servers
     * advertising worktree.lineage.crossMachine. The new worktree nests under it. */
    crossStoreParent: CrossStoreParentRefSchema.optional(),
    /** Orchestration picked the parent; omitted by older coordinators, whose children record `cli`. */
    crossStoreParentInferredFrom: z.literal('orchestration-context').optional(),
    /** The bot owning the worker's workspace on the coordinator's store; older hosts strip it. */
    botOwner: WorkspaceBotOwnerSchema.optional()
  })
)

export type FederationAttachStartInput = z.infer<typeof FederationAttachStartParams>
