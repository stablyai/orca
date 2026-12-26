import { z } from 'zod'
import { FullGitObjectId } from '../../rpc-contract/source-control/git-core-params'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { isGitHistoryRefName } from '../../git/history/git-history-revisions'
import { GIT_HISTORY_MAX_LIMIT } from '../../git/history/git-history-types'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

/**
 * Read-only Git data of a workspace, for full-access workers.
 *
 * Every method takes the same `workspaceId` the other workspace methods take, and the host that
 * owns the workspace answers it — this machine, or the paired Orca server the workspace lives on
 * (plan DP-20261129-09 REQ-001). A plugin therefore reads a repository it cannot reach from its
 * own process, without learning where that repository really lives.
 *
 * `repo` is always a workspace-root-relative path — `''` is the root repository — and never an
 * absolute path or one that climbs out with `..`.
 */

export const PLUGIN_GIT_WORKSPACE_ID_MAX_LENGTH = 1024
export const PLUGIN_GIT_REPO_PATH_MAX_LENGTH = 4096
/** The runtime caps a history page at {@link GIT_HISTORY_MAX_LIMIT}; one bound, derived, so they cannot drift. */
export const PLUGIN_GIT_MAX_LIMIT = GIT_HISTORY_MAX_LIMIT
export const PLUGIN_GIT_MAX_SKIP = 100_000
/** Subject length the result accepts; a longer one is cut to this before it leaves the host. */
export const PLUGIN_GIT_SUBJECT_MAX_LENGTH = 4096
/** A generated commit message is public text; the result schema bounds it here. */
export const PLUGIN_GIT_MESSAGE_MAX_LENGTH = 4096
/** Author length the result accepts; a longer one is cut to this before it leaves the host. */
export const PLUGIN_GIT_AUTHOR_MAX_LENGTH = 512
/** Ref-name length the result accepts; a branch is a path below `refs/heads/`, so it can be long. */
export const PLUGIN_GIT_REF_NAME_MAX_LENGTH = 1024

const workspaceId = lazyZodSchema(() => z.string().min(1).max(PLUGIN_GIT_WORKSPACE_ID_MAX_LENGTH))
/** A workspace-root-relative repository path; the binding refuses `..` and absolute paths. */
const repoPath = lazyZodSchema(() => z.string().max(PLUGIN_GIT_REPO_PATH_MAX_LENGTH))
const limit = lazyZodSchema(() => z.number().int().positive().max(PLUGIN_GIT_MAX_LIMIT))
const skip = lazyZodSchema(() => z.number().int().nonnegative().max(PLUGIN_GIT_MAX_SKIP))
const sha = lazyZodSchema(() => z.string().min(1).max(128))
const historyRefName = lazyZodSchema(() =>
  z.string().max(1024).refine(isGitHistoryRefName, 'Expected full branch or tag ref names')
)

const workspaceReposParams = lazyZodSchema(() => z.strictObject({ workspaceId }))
const workspaceReposResult = lazyZodSchema(() =>
  z.object({
    repos: z.array(
      z.object({
        /** Path from the workspace root; `''` is the root repository. */
        relPath: z.string().max(PLUGIN_GIT_REPO_PATH_MAX_LENGTH),
        name: z.string().max(512),
        // A branch below `refs/heads/` is a path: Git accepts names far beyond 512 characters,
        // and a shorter cap here would fail the whole scan for one repository.
        branch: z.string().max(PLUGIN_GIT_REF_NAME_MAX_LENGTH).nullable(),
        head: z.string().max(128).nullable()
      })
    ),
    /** Changes whenever the answer would differ; a panel refetches on a new value. */
    revision: z.string().max(128)
  })
)

const historyParams = lazyZodSchema(() =>
  z.strictObject({
    workspaceId,
    repo: repoPath,
    limit,
    /** Walk this ref's history instead of HEAD's (full branch or tag ref name). */
    baseRef: historyRefName.optional(),
    /** `all`, `head`, or the full ref names to walk; absent walks HEAD. */
    refs: z
      .union([z.literal('head'), z.literal('all'), z.array(historyRefName).max(1000)])
      .optional(),
    skip: skip.optional(),
    /** Read each commit's diff stat; the host pays one diff per commit. */
    includeStatistics: z.boolean().optional()
  })
)
const historyResult = lazyZodSchema(() =>
  z.object({
    commits: z.array(
      z.object({
        sha,
        // An octopus merge may name any number of parents; a cap here fails the whole page.
        parents: z.array(sha),
        /** Author name; absent when the host could not read it. */
        author: z.string().max(PLUGIN_GIT_AUTHOR_MAX_LENGTH).nullable(),
        /** Epoch milliseconds of the commit, as the host's history rows carry it. */
        timestamp: z.number().finite().nullable(),
        subject: z.string().max(PLUGIN_GIT_SUBJECT_MAX_LENGTH),
        // A commit can carry any number of tags and branches; a count bound here would fail the
        // whole page rather than the one crowded commit.
        refs: z.array(z.string().max(1024)),
        /** Diff stat; null when not requested or Git reports none (merge, empty commit). */
        statistics: z
          .object({
            files: z.number().int().nonnegative(),
            insertions: z.number().int().nonnegative(),
            deletions: z.number().int().nonnegative()
          })
          .nullable()
      })
    ),
    hasMore: z.boolean()
  })
)

const refsParams = lazyZodSchema(() => z.strictObject({ workspaceId, repo: repoPath }))
const refsResult = lazyZodSchema(() =>
  z.object({
    refs: z.array(
      z.object({
        /** The ref's own id, e.g. `refs/heads/main`. */
        id: z.string().min(1).max(1024),
        /** The short name a person reads. */
        name: z.string().min(1).max(1024),
        /** The commit it points at, when the host read one. */
        revision: z.string().max(128).nullable(),
        /** `branches`, `remote branches` or `tags`: what kind of ref it is. */
        category: z.string().max(64).nullable(),
        /** Whether a worktree has this ref checked out. The path itself stays on the host. */
        worktree: z.boolean()
      })
    )
  })
)

const remotesParams = lazyZodSchema(() => z.strictObject({ workspaceId, repo: repoPath }))
const remotesResult = lazyZodSchema(() =>
  z.object({
    remotes: z.array(
      z.object({
        /** The remote's name in `.git/config`, e.g. `origin`. */
        name: z.string().min(1).max(256),
        /** Its URL with credentials removed; SSH's required `git@` stays. */
        url: z.string().min(1).max(4096)
      })
    )
  })
)

const statusParams = lazyZodSchema(() => z.strictObject({ workspaceId, repo: repoPath }))
const statusResult = lazyZodSchema(() =>
  z.object({
    entries: z.array(
      z.object({
        path: z.string().max(PLUGIN_GIT_REPO_PATH_MAX_LENGTH),
        /** The host's file-status word: modified, added, deleted, renamed, untracked or copied. */
        status: z.string().max(16),
        /** `staged`, `unstaged` or `untracked`. */
        area: z.string().max(32),
        oldPath: z.string().max(PLUGIN_GIT_REPO_PATH_MAX_LENGTH).nullable(),
        /** Lines this row adds; null when the host did not count them. */
        added: z.number().int().nonnegative().nullable(),
        removed: z.number().int().nonnegative().nullable(),
        /** Git left this path unmerged; older hosts omit the flag (absent means not conflicted). */
        conflicted: z.boolean().optional()
      })
    ),
    head: z.string().max(128).nullable(),
    /** The checked-out branch, short-named like `git.refs` and `git.workspaceRepos` report it. */
    branch: z.string().max(1024).nullable(),
    upstream: z
      .object({
        hasUpstream: z.boolean(),
        upstreamName: z.string().max(1024).nullable(),
        ahead: z.number().int().nonnegative(),
        behind: z.number().int().nonnegative()
      })
      .nullable()
  })
)

const commitFilesParams = lazyZodSchema(() =>
  z.strictObject({ workspaceId, repo: repoPath, sha: FullGitObjectId })
)
const commitFilesResult = lazyZodSchema(() =>
  z.object({
    entries: z.array(
      z.object({
        path: z.string().max(PLUGIN_GIT_REPO_PATH_MAX_LENGTH),
        /** The change letter (`A`, `M`, `D`, `R`, ...). */
        status: z.string().max(8),
        oldPath: z.string().max(PLUGIN_GIT_REPO_PATH_MAX_LENGTH).nullable(),
        added: z.number().int().nonnegative().nullable(),
        removed: z.number().int().nonnegative().nullable()
      })
    )
  })
)

const diffParams = lazyZodSchema(() =>
  z.strictObject({
    workspaceId,
    repo: repoPath,
    /** The commit to diff against its parent; `WIP` reads the working tree. */
    target: z
      .string()
      .max(64)
      .refine(
        (value) => value === 'WIP' || FullGitObjectId.safeParse(value).success,
        'Expected WIP or a full git object id'
      ),
    /** The file of the change to read; the binding refuses a call without it. */
    path: z.string().max(PLUGIN_GIT_REPO_PATH_MAX_LENGTH),
    /** With `WIP`: read the index instead of the working tree. */
    staged: z.boolean().optional(),
    /**
     * The rename source of `path`, when the change is a rename (`git.status` /
     * `git.commitFiles` report it). Without it a staged rename reads its original from the
     * new path, which does not exist in HEAD, and the file appears entirely added.
     */
    oldPath: z.string().max(PLUGIN_GIT_REPO_PATH_MAX_LENGTH).optional()
  })
)
const diffResult = lazyZodSchema(() =>
  z.object({
    /** `text` carries the two sides as text; `binary` only flags the file. */
    kind: z.enum(['text', 'binary']),
    originalContent: z.string(),
    modifiedContent: z.string(),
    path: z.string().max(PLUGIN_GIT_REPO_PATH_MAX_LENGTH)
  })
)

const generateCommitMessageParams = lazyZodSchema(() =>
  z.strictObject({ workspaceId, repo: repoPath })
)
const generateCommitMessageResult = lazyZodSchema(() =>
  z.union([
    z.object({
      success: z.literal(true),
      /** The generated commit message; the plugin shows it in the commit box for review. */
      message: z.string().max(PLUGIN_GIT_MESSAGE_MAX_LENGTH)
    }),
    z.object({
      success: z.literal(false),
      /** Why generation failed, in English; a canceled run also sets `canceled`. */
      error: z.string().max(4096),
      canceled: z.boolean().optional()
    })
  ])
)

export const PLUGIN_GIT_API = {
  'git.workspaceRepos': spec({
    summary:
      'Lists the Git repositories inside a workspace, the root one included, as the host that owns the workspace sees them.',
    since: 11,
    scope: 'any-workspace',
    capability: 'workspace:read',
    mutation: false,
    surfaces: WORKER_ONLY,
    params: workspaceReposParams,
    result: workspaceReposResult
  }),
  'git.history': spec({
    summary: 'Reads one page of a repository commit history on the host that owns the workspace.',
    since: 11,
    paramsSince: { includeStatistics: 12 },
    scope: 'any-workspace',
    capability: 'workspace:read',
    mutation: false,
    surfaces: WORKER_ONLY,
    params: historyParams,
    result: historyResult
  }),
  'git.refs': spec({
    summary: 'Reads the branches, remote branches and tags of a repository on its owner host.',
    since: 11,
    scope: 'any-workspace',
    capability: 'workspace:read',
    mutation: false,
    surfaces: WORKER_ONLY,
    params: refsParams,
    result: refsResult
  }),
  'git.remotes': spec({
    summary:
      'Lists the configured remotes of a repository on its owner host, with credentials removed from each URL.',
    since: 14,
    scope: 'any-workspace',
    capability: 'workspace:read',
    mutation: false,
    surfaces: WORKER_ONLY,
    params: remotesParams,
    result: remotesResult
  }),
  'git.status': spec({
    summary: 'Reads a repository working-tree status on the host that owns the workspace.',
    since: 11,
    scope: 'any-workspace',
    capability: 'workspace:read',
    mutation: false,
    surfaces: WORKER_ONLY,
    params: statusParams,
    result: statusResult
  }),
  'git.commitFiles': spec({
    summary: 'Lists the files changed by a full 40- or 64-digit commit ID on the workspace host.',
    since: 11,
    scope: 'any-workspace',
    capability: 'workspace:read',
    mutation: false,
    surfaces: WORKER_ONLY,
    params: commitFilesParams,
    result: commitFilesResult
  }),
  'git.diff': spec({
    summary:
      'Reads both sides of a file diff on the workspace host. Use WIP or a full 40- or 64-digit commit ID.',
    since: 11,
    scope: 'any-workspace',
    capability: 'workspace:read',
    mutation: false,
    surfaces: WORKER_ONLY,
    params: diffParams,
    result: diffResult
  }),
  'git.generateCommitMessage': spec({
    summary:
      "Summarizes the staged changes of the named repository as a commit message, with the host owner's AI agent settings.",
    since: 17,
    scope: 'any-workspace',
    capability: 'workspace:read',
    mutation: false,
    surfaces: WORKER_ONLY,
    params: generateCommitMessageParams,
    result: generateCommitMessageResult
  })
}
