import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import {
  PLUGIN_GIT_REPO_PATH_MAX_LENGTH,
  PLUGIN_GIT_WORKSPACE_ID_MAX_LENGTH
} from './plugin-host-api-git'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

/**
 * The Git writes a full-access worker may run on a workspace: fetch and pull the root repository,
 * create or switch a local branch, and stage, unstage or discard paths in one repository of it,
 * and commit the staged paths of one repository.
 *
 * Every method takes the same `workspaceId` the read-only `git.*` methods take, and the host that
 * owns the workspace runs it — this machine, or the paired Orca server the workspace lives on — so
 * a plugin never runs git itself and a remote workspace acts exactly as Orca's Source Control does
 * (plan DP-20261201-11 REQ-014).
 *
 * Fetch and pull still address the workspace root repository only. The file writes and the commit
 * name a repository with `repo` — `''` is the workspace root — and take paths relative to that
 * repository's root (plan DP-20261208-01 REQ-007, REQ-008; plan DP-20261208-02 REQ-018).
 */

const workspaceId = lazyZodSchema(() => z.string().min(1).max(PLUGIN_GIT_WORKSPACE_ID_MAX_LENGTH))
/** A workspace-root-relative repository path; `''` is the workspace root, as the reads take it. */
const repoPath = lazyZodSchema(() => z.string().max(PLUGIN_GIT_REPO_PATH_MAX_LENGTH))
/** Repository-relative paths; the runtime refuses an empty pathspec, so neither does this list. */
const filePaths = lazyZodSchema(() =>
  z.array(z.string().min(1).max(PLUGIN_GIT_REPO_PATH_MAX_LENGTH)).min(1).max(2000)
)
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
const fileWriteParams = lazyZodSchema(() =>
  z.strictObject({ workspaceId, repo: repoPath, paths: filePaths })
)
/** The message Git records; a whitespace-only one is refused here and by the runtime. */
const commitMessage = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(4096)
    .refine((value) => value.trim().length > 0, 'Missing commit message')
)
const commitParams = lazyZodSchema(() =>
  z.strictObject({ workspaceId, repo: repoPath, message: commitMessage })
)

const okResult = lazyZodSchema(() => z.object({ ok: z.literal(true) }))
const branchResult = lazyZodSchema(() => z.object({ ok: z.literal(true), branch: branchName }))
/** `sha` is the repository's new HEAD; null when the host could not read one. */
const commitResult = lazyZodSchema(() =>
  z.object({ ok: z.literal(true), sha: z.string().max(128).nullable() })
)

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
  }),
  'git.stage': spec({
    summary:
      'Stages the listed paths inside the named repository of a workspace, on the host that owns the workspace; each path is relative to the repository root.',
    since: 16,
    scope: 'any-workspace',
    capability: 'workspace:write',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: fileWriteParams,
    result: okResult
  }),
  'git.unstage': spec({
    summary:
      'Unstages the listed paths inside the named repository of a workspace, on the host that owns the workspace; each path is relative to the repository root.',
    since: 16,
    scope: 'any-workspace',
    capability: 'workspace:write',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: fileWriteParams,
    result: okResult
  }),
  'git.discard': spec({
    summary:
      'Discards the working-tree changes of the listed paths inside the named repository of a workspace, on the host that owns the workspace; each path is relative to the repository root.',
    since: 16,
    scope: 'any-workspace',
    capability: 'workspace:write',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: fileWriteParams,
    result: okResult
  }),
  'git.commit': spec({
    summary:
      'Commits the staged changes of the named repository of a workspace, on the host that owns the workspace, and answers the new HEAD commit id.',
    since: 17,
    scope: 'any-workspace',
    capability: 'workspace:write',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: commitParams,
    result: commitResult
  })
}
