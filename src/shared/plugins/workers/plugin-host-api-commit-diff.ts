import { z } from 'zod'
import { isRuntimePathAbsolute } from '../../file-access/cross-platform-path'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'
import {
  isPluginWorkspaceRelativePath,
  PLUGIN_HOST_ID_MAX_LENGTH,
  PLUGIN_HOST_TEXT_MAX_LENGTH,
  pluginWorkspaceIdSchema
} from './plugin-host-api-workspace-methods'

export const PLUGIN_HOST_API_1_11_SINCE = '1.4.288'

const editorOpenCommitDiffParams = lazyZodSchema(() =>
  z.strictObject({
    workspaceId: pluginWorkspaceIdSchema,
    /** Absolute Git root on the workspace's host. It must match the workspace's checkout. */
    repoRoot: z
      .string()
      .min(1)
      .max(PLUGIN_HOST_ID_MAX_LENGTH)
      .refine((root) => !root.includes('\0') && isRuntimePathAbsolute(root), 'invalid Git root'),
    /** A full SHA-1 or SHA-256 commit object ID. */
    commitId: z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i),
    /** A changed path in the commit. Omit to open the combined diff. */
    path: z
      .string()
      .min(1)
      .max(PLUGIN_HOST_TEXT_MAX_LENGTH)
      .refine(
        (path) => !path.includes('\0') && isPluginWorkspaceRelativePath(path),
        'invalid Git path'
      )
      .optional()
  })
)

export const PLUGIN_COMMIT_DIFF_API = {
  'editor.openCommitDiff': spec({
    summary:
      'Opens the native diff for a Git commit, or one changed file in that commit. Desktop app only.',
    since: 11,
    scope: 'any-workspace',
    capability: 'workspace:write',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: editorOpenCommitDiffParams,
    result: lazyZodSchema(() => z.object({ opened: z.literal(true) }))
  })
}
