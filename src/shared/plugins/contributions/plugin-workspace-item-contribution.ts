import { z, type RefinementCtx } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { safePluginDisplayText } from '../manifest/plugin-display-text'
import { pluginCommandIdSchema, pluginIdSchema } from '../manifest/plugin-manifest-fields'
import { pluginFieldDoc } from '../manifest/plugin-schema-field-docs'
import { PLUGIN_DECLARATIVE_TONES } from '../declarative/plugin-declarative-prop-schemas'
import { PLUGIN_PANEL_ICONS } from './plugin-panel-contribution'
import { PLUGIN_HOST_API_1_11_SINCE } from '../workers/plugin-host-api-1-11'

/** First release that reads `contributes.workspaceItems` and `workspace.setItems`. */
export const PLUGIN_WORKSPACE_ITEMS_SINCE = PLUGIN_HOST_API_1_11_SINCE
export const PLUGIN_WORKSPACE_ITEM_PROVIDER_LIMIT = 4
export const PLUGIN_WORKSPACE_ITEMS_PER_WORKSPACE_LIMIT = 20
export const PLUGIN_WORKSPACE_ITEM_WORKSPACES_LIMIT = 200
export const PLUGIN_WORKSPACE_ITEM_TEXT_MAX_LENGTH = 80
export const PLUGIN_WORKSPACE_ITEM_BADGE_MAX_LENGTH = 16
export const PLUGIN_WORKSPACE_ITEM_TOOLTIP_MAX_LENGTH = 200
export const PLUGIN_WORKSPACE_ITEM_ARGS_MAX_KEYS = 8
export const PLUGIN_WORKSPACE_ITEM_ARGS_MAX_BYTES = 1024

const SINCE = PLUGIN_WORKSPACE_ITEMS_SINCE

export const pluginWorkspaceItemProviderSchema = lazyZodSchema(() =>
  z
    .object({
      id: pluginIdSchema.meta(
        pluginFieldDoc(
          "Provider id, unique among this plugin's workspace item providers; `workspace.setItems` may name it.",
          SINCE,
          ['linked-docs']
        )
      ),
      title: safePluginDisplayText(z.string().min(1).max(40)).meta(
        pluginFieldDoc('Short section title shown in plugin details and review.', SINCE, [
          'Linked docs'
        ])
      ),
      icon: z
        .enum(PLUGIN_PANEL_ICONS)
        .optional()
        .meta(
          pluginFieldDoc('Optional default icon for items under this provider.', SINCE, ['link'])
        )
    })
    .strict()
    .meta({
      id: 'WorkspaceItemContribution',
      description:
        'A provider of clickable workspace-scoped items shown under workspaces in the left sidebar. Requires `trusted-worker` and `main`.'
    })
)

export type PluginWorkspaceItemContribution = z.infer<typeof pluginWorkspaceItemProviderSchema>

export const pluginWorkspaceItemArgsSchema = lazyZodSchema(() =>
  z
    .record(
      z.string().min(1).max(64),
      z.union([z.string().max(512), z.number().finite(), z.boolean()])
    )
    .refine(
      (args) => Object.keys(args).length <= PLUGIN_WORKSPACE_ITEM_ARGS_MAX_KEYS,
      `args supports at most ${PLUGIN_WORKSPACE_ITEM_ARGS_MAX_KEYS} keys`
    )
    .refine(
      (args) =>
        new TextEncoder().encode(JSON.stringify(args)).byteLength <=
        PLUGIN_WORKSPACE_ITEM_ARGS_MAX_BYTES,
      `args exceeds ${PLUGIN_WORKSPACE_ITEM_ARGS_MAX_BYTES} bytes`
    )
)

export const pluginWorkspaceItemSchema = lazyZodSchema(() =>
  z.strictObject({
    id: pluginIdSchema,
    text: safePluginDisplayText(z.string().min(1).max(PLUGIN_WORKSPACE_ITEM_TEXT_MAX_LENGTH)),
    icon: z.enum(PLUGIN_PANEL_ICONS).optional(),
    badge: safePluginDisplayText(
      z.string().min(1).max(PLUGIN_WORKSPACE_ITEM_BADGE_MAX_LENGTH)
    ).optional(),
    tone: z.enum(PLUGIN_DECLARATIVE_TONES).optional(),
    tooltip: safePluginDisplayText(
      z.string().max(PLUGIN_WORKSPACE_ITEM_TOOLTIP_MAX_LENGTH)
    ).optional(),
    command: pluginCommandIdSchema,
    args: pluginWorkspaceItemArgsSchema.optional()
  })
)

export type PluginWorkspaceItem = z.infer<typeof pluginWorkspaceItemSchema>

export type PluginWorkspaceItemEntry = {
  pluginKey: string
  providerId: string
  items: readonly PluginWorkspaceItem[]
}

/** Snapshot keyed by workspace id, then `${pluginKey}\0${providerId}`. */
export type PluginWorkspaceItemsSnapshot = Readonly<
  Record<string, Readonly<Record<string, PluginWorkspaceItemEntry>>>
>

/** Per-workspace patch broadcast over IPC so unchanged sidebar cards keep object identity. */
export type PluginWorkspaceItemsPatch = Readonly<
  Record<string, Readonly<Record<string, PluginWorkspaceItemEntry>> | null>
>

export const PLUGIN_WORKSPACE_ITEMS_CHANGED_CHANNEL = 'plugins:workspaceItemsChanged'

export function validatePluginWorkspaceItems(
  contributes: {
    workspaceItems: readonly { id: string }[]
  },
  ctx: RefinementCtx
): void {
  const ids = new Set<string>()
  for (const [index, item] of contributes.workspaceItems.entries()) {
    if (ids.has(item.id)) {
      ctx.addIssue({
        code: 'custom',
        path: ['contributes', 'workspaceItems', index],
        message: `duplicate workspaceItems id: ${item.id}`
      })
    }
    ids.add(item.id)
  }
}
