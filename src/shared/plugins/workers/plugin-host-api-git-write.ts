import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { PLUGIN_GIT_WORKSPACE_ID_MAX_LENGTH } from './plugin-host-api-git'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

/**
 * The Git writes a full-access worker may run on a workspace: fetch and pull the root repository,
 * and create or switch a local branch.
 *
 * Every method takes the same `workspaceId` the read-only `git.*` methods take, and the host that
 * owns the workspace runs it — this machine, or the paired Orca server the workspace lives on — so
 * a plugin never runs git itself and a remote workspace acts exactly as Orca's Source Control does
 * (plan DP-20261201-11 REQ-014).
 *
 * The runtime's write methods take no repository path, so these methods address the workspace root
 * repository only (plan DP-20261201-11 D-003).
 */

const workspaceId = lazyZodSchema(() => z.string().min(1).max(PLUGIN_GIT_WORKSPACE_ID_MAX_LENGTH))
/** The name a person typed; the runtime validates it as a branch name before git sees it. */
const branchName = lazyZodSchema(() => z.string().min(1).max(1024))
/** A full commit id, as the runtime's `GitCreateBranch` takes it; a short sha names no commit. */
const fullCommitId = lazyZodSchema(() =>
  z.string().regex(/^(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/, 'Expected a full git object id')
)

const fetchParams = lazyZodSchema(() => z.strictObject({ workspaceId }))
const pullParams = lazyZodSchema(() => z.strictObject({ workspaceId }))
const createBranchParams = lazyZodSchema(() =>
  z.strictObject({ workspaceId, name: branchName, startPoint: fullCommitId })
)
const switchBranchParams = lazyZodSchema(() => z.strictObject({ workspaceId, name: branchName }))

const okResult = lazyZodSchema(() => z.object({ ok: z.literal(true) }))
const branchResult = lazyZodSchema(() => z.object({ ok: z.literal(true), branch: branchName }))

export const PLUGIN_GIT_WRITE_API = {
  'git.fetch': spec({
    summary:
      'Fetches from the configured remotes into the workspace root repository, on the host that owns the workspace.',
    since: 15,
    scope: 'any-workspace',
    capability: 'workspace:write',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: fetchParams,
    result: okResult
  }),
  'git.pull': spec({
    summary:
      'Pulls the checked-out branch of the workspace root repository, on the host that owns the workspace.',
    since: 15,
    scope: 'any-workspace',
    capability: 'workspace:write',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: pullParams,
    result: okResult
  }),
  'git.createBranch': spec({
    summary:
      'Creates a local branch at a full commit id in the workspace root repository, without switching to it.',
    since: 15,
    scope: 'any-workspace',
    capability: 'workspace:write',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: createBranchParams,
    result: branchResult
  }),
  'git.switchBranch': spec({
    summary:
      'Switches the workspace checkout to an existing local branch, on the host that owns the workspace.',
    since: 15,
    scope: 'any-workspace',
    capability: 'workspace:write',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: switchBranchParams,
    result: branchResult
  })
}
