import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { pluginIdSchema } from '../manifest/plugin-manifest-fields'
import {
  PLUGIN_WORKSPACE_ITEMS_PER_WORKSPACE_LIMIT,
  pluginWorkspaceItemSchema
} from '../contributions/plugin-workspace-item-contribution'
import { pluginWorkspaceIdSchema } from './plugin-host-api-workspace-methods'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

const workspaceSetItemsParams = lazyZodSchema(() =>
  z.strictObject({
    workspaceId: pluginWorkspaceIdSchema,
    /** Declared `contributes.workspaceItems[].id`; defaults to the plugin's first provider. */
    providerId: pluginIdSchema.optional(),
    /** Replaces all items for this provider and workspace; `[]` clears them. Item ids must be unique. */
    items: z
      .array(pluginWorkspaceItemSchema)
      .max(PLUGIN_WORKSPACE_ITEMS_PER_WORKSPACE_LIMIT)
      .refine(
        (items) => new Set(items.map((item) => item.id)).size === items.length,
        'items ids must be unique within a provider and workspace'
      )
  })
)
const workspaceSetItemsResult = lazyZodSchema(() => z.object({ ok: z.literal(true) }))

/** Worker API for publishing clickable items under workspaces in the left sidebar. */
export const PLUGIN_WORKSPACE_ITEMS_API = {
  'workspace.setItems': spec({
    summary: `Replaces the clickable items this plugin shows under a workspace in the left sidebar (at most ${PLUGIN_WORKSPACE_ITEMS_PER_WORKSPACE_LIMIT} items per workspace, cleared with \`[]\`). Desktop app only; lasts until Orca restarts and clears when the plugin is disabled, removed, updated, or restarted.`,
    since: 11,
    scope: 'plugin-private',
    capability: 'workspace:read',
    // Why not audited: like statusBar.update, it only redraws the plugin's own workspace rows.
    mutation: false,
    surfaces: WORKER_ONLY,
    params: workspaceSetItemsParams,
    result: workspaceSetItemsResult
  })
}
