import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'
import { PLUGIN_GIT_REPO_PATH_MAX_LENGTH } from './plugin-host-api-git'
import {
  isPluginWorkspaceRelativePath,
  isWorkspaceRelativeRepo,
  pluginWorkspaceIdSchema
} from './plugin-host-api-workspace-methods'

/** Opening a file's diff in an editor tab, for workers; the tab itself belongs to Orca's editor. */

const FULL_COMMIT_ID = /^(?:[0-9a-fA-F]{40}|[0-9a-fA-F]{64})$/

const editorOpenDiffParams = lazyZodSchema(() =>
  z
    .strictObject({
      workspaceId: pluginWorkspaceIdSchema,
      /** A workspace-root-relative repository directory; `''` is the root repository. */
      repo: z
        .string()
        .max(PLUGIN_GIT_REPO_PATH_MAX_LENGTH)
        .refine(isWorkspaceRelativeRepo, 'repo must be a path inside the workspace'),
      /** Relative to the repository, `/`-separated; it must stay inside it. */
      path: z
        .string()
        .min(1)
        // Git result paths already allow PLUGIN_GIT_REPO_PATH_MAX_LENGTH; a shorter cap here would
        // reject a path `git.status` just reported.
        .max(PLUGIN_GIT_REPO_PATH_MAX_LENGTH)
        .refine(isPluginWorkspaceRelativePath, 'path must be relative and inside the workspace')
        // Why: the path reaches git, where a leading dash would parse as an option.
        .refine((path) => !path.startsWith('-'), 'path must not start with -'),
      /** `WIP` reads the working tree; a full object id reads that commit against its parent. */
      target: z
        .string()
        .max(128)
        .refine(
          (target) => target === 'WIP' || FULL_COMMIT_ID.test(target),
          'target must be WIP or a full commit id'
        ),
      /** With `WIP`: read the index instead of the working tree. */
      staged: z.boolean().optional(),
      /**
       * With `WIP`: the rename source of `path` (what `git.status` reports as `oldPath`). Without
       * it the staged side of a rename reads from HEAD at the new path and the file appears added.
       */
      oldPath: z
        .string()
        .min(1)
        .max(PLUGIN_GIT_REPO_PATH_MAX_LENGTH)
        .refine(isPluginWorkspaceRelativePath, 'oldPath must be relative and inside the workspace')
        .optional()
    })
    .superRefine((value, ctx) => {
      if (value.staged !== undefined && value.target !== 'WIP') {
        ctx.addIssue({
          code: 'custom',
          path: ['staged'],
          message: 'staged is only allowed with target WIP'
        })
      }
      if (value.oldPath !== undefined && value.target !== 'WIP') {
        ctx.addIssue({
          code: 'custom',
          path: ['oldPath'],
          message: 'oldPath is only allowed with target WIP'
        })
      }
    })
)
const editorOpenDiffResult = lazyZodSchema(() => z.object({ opened: z.literal(true) }))

export const PLUGIN_EDITOR_DIFF_API = {
  'editor.openDiff': spec({
    summary:
      "Opens one file's diff in an editor tab of Orca's window. `target` is `WIP` for the working tree (`staged` reads the index, `oldPath` names a rename's source) or a full 40/64-character commit id to compare the commit against its parent; no other target is accepted, and `staged` is refused for a commit. Desktop app only.",
    since: 13,
    scope: 'any-workspace',
    capability: 'workspace:write',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: editorOpenDiffParams,
    result: editorOpenDiffResult
  })
}
