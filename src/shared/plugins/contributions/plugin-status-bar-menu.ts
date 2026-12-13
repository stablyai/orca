import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { safePluginDisplayText } from '../manifest/plugin-display-text'
import { pluginCommandIdSchema, pluginIdSchema } from '../manifest/plugin-manifest-fields'
import { pluginFieldDoc } from '../manifest/plugin-schema-field-docs'
import { PLUGIN_DECLARATIVE_TONES } from '../declarative/plugin-declarative-prop-schemas'
import { PLUGIN_HOST_API_1_11_SINCE } from '../workers/plugin-host-api-1-11'
import { PLUGIN_PANEL_ICONS } from './plugin-panel-contribution'

export const PLUGIN_STATUS_BAR_MENU_ENTRY_LIMIT = 16
export const PLUGIN_STATUS_BAR_MENU_LABEL_MAX_LENGTH = 64
export const PLUGIN_STATUS_BAR_MENU_DETAIL_MAX_LENGTH = 96

const SINCE = PLUGIN_HOST_API_1_11_SINCE

const menuItemSchema = lazyZodSchema(() =>
  z.strictObject({
    id: pluginIdSchema.meta(pluginFieldDoc('Entry id, unique within the menu.', SINCE, ['next'])),
    label: safePluginDisplayText(
      z.string().min(1).max(PLUGIN_STATUS_BAR_MENU_LABEL_MAX_LENGTH)
    ).meta(pluginFieldDoc('Row text.', SINCE, ['Answer next'])),
    detail: safePluginDisplayText(z.string().max(PLUGIN_STATUS_BAR_MENU_DETAIL_MAX_LENGTH))
      .optional()
      .meta(pluginFieldDoc('Muted text after the label, such as a count.', SINCE, ['3 pending'])),
    icon: z
      .enum(PLUGIN_PANEL_ICONS)
      .optional()
      .meta(pluginFieldDoc('Icon before the label.', SINCE)),
    tone: z
      .enum(PLUGIN_DECLARATIVE_TONES)
      .optional()
      .meta(pluginFieldDoc('Colour of the row. Defaults to `neutral`.', SINCE)),
    command: pluginCommandIdSchema
      .optional()
      .meta(
        pluginFieldDoc(
          "Id of a command in this plugin's `contributes.commands`, run when the row is chosen. A row without one is a note.",
          SINCE
        )
      ),
    disabled: z
      .boolean()
      .optional()
      .meta(pluginFieldDoc('Shows the row but cannot be chosen.', SINCE))
  })
)

const menuSeparatorSchema = lazyZodSchema(() => z.strictObject({ separator: z.literal(true) }))

/** A row, or `{ separator: true }` for a divider. */
export const pluginStatusBarMenuEntrySchema = lazyZodSchema(() =>
  z.union([menuItemSchema, menuSeparatorSchema])
)
export type PluginStatusBarMenuEntry = z.infer<typeof pluginStatusBarMenuEntrySchema>

export const pluginStatusBarMenuSchema = lazyZodSchema(() =>
  z
    .array(pluginStatusBarMenuEntrySchema)
    .max(PLUGIN_STATUS_BAR_MENU_ENTRY_LIMIT)
    .superRefine((entries, ctx) => {
      const ids = new Set<string>()
      for (const [index, entry] of entries.entries()) {
        if (!('id' in entry)) {
          continue
        }
        if (ids.has(entry.id)) {
          ctx.addIssue({
            code: 'custom',
            path: [index, 'id'],
            message: `duplicate id: ${entry.id}`
          })
        }
        ids.add(entry.id)
      }
    })
)

export const pluginStatusBarMenuTitleSchema = lazyZodSchema(() =>
  safePluginDisplayText(z.string().max(PLUGIN_STATUS_BAR_MENU_LABEL_MAX_LENGTH))
)

/** Ids of the commands a menu's rows run. */
export function pluginStatusBarMenuCommandIds(
  menu: readonly PluginStatusBarMenuEntry[] | undefined
): string[] {
  return (menu ?? []).flatMap((entry) =>
    'command' in entry && entry.command ? [entry.command] : []
  )
}
