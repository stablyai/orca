import { z, type RefinementCtx } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { safePluginDisplayText } from '../manifest/plugin-display-text'
import { pluginCommandIdSchema, pluginIdSchema } from '../manifest/plugin-manifest-fields'
import { pluginFieldDoc } from '../manifest/plugin-schema-field-docs'
import { PLUGIN_DECLARATIVE_TONES } from '../declarative/plugin-declarative-prop-schemas'
import { PLUGIN_PANEL_ICONS } from './plugin-panel-contribution'

/** First release that reads `contributes.statusBarItems` and `statusBar.update`. */
export const PLUGIN_STATUS_BAR_SINCE = '1.4.248'
export const PLUGIN_STATUS_BAR_ITEM_LIMIT = 8
export const PLUGIN_STATUS_BAR_TEXT_MAX_LENGTH = 64
export const PLUGIN_STATUS_BAR_TOOLTIP_MAX_LENGTH = 256
/** First release that draws `meters` on a status bar item. */
export const PLUGIN_STATUS_BAR_METERS_SINCE = '1.4.292'
export const PLUGIN_STATUS_BAR_METER_LIMIT = 4
export const PLUGIN_STATUS_BAR_METER_LABEL_MAX_LENGTH = 64

const SINCE = PLUGIN_STATUS_BAR_SINCE

const pluginStatusBarMeterSchema = lazyZodSchema(() =>
  z.strictObject({
    value: z
      .number()
      .min(0)
      .max(1)
      .meta(
        pluginFieldDoc(
          'How full the bar is, from 0 (empty) to 1 (full).',
          PLUGIN_STATUS_BAR_METERS_SINCE,
          [0.42]
        )
      ),
    label: safePluginDisplayText(z.string().max(PLUGIN_STATUS_BAR_METER_LABEL_MAX_LENGTH))
      .optional()
      .meta(
        pluginFieldDoc(
          'What the bar measures, for screen readers. Defaults to the item tooltip.',
          PLUGIN_STATUS_BAR_METERS_SINCE,
          ['5h window']
        )
      )
  })
)

/** The fields a worker may change at runtime; the manifest declares their first values. */
export const pluginStatusBarItemDisplayFields = {
  text: safePluginDisplayText(z.string().max(PLUGIN_STATUS_BAR_TEXT_MAX_LENGTH))
    .optional()
    .meta(pluginFieldDoc('Short label shown in the status bar.', SINCE, ['3 blocked'])),
  icon: z
    .enum(PLUGIN_PANEL_ICONS)
    .optional()
    .meta(pluginFieldDoc('Icon shown before the text, from the panel icon set.', SINCE, ['bell'])),
  tone: z
    .enum(PLUGIN_DECLARATIVE_TONES)
    .optional()
    .meta(pluginFieldDoc('Colour of the item. Defaults to `neutral`.', SINCE, ['warning'])),
  tooltip: safePluginDisplayText(z.string().max(PLUGIN_STATUS_BAR_TOOLTIP_MAX_LENGTH))
    .optional()
    .meta(pluginFieldDoc('Shown on hover. Defaults to the plugin name.', SINCE))
}

const METERS_DOC = `Bars shown after the icon and before the text, drawn like the bars of Orca usage items. Each is \`{ value, label? }\`: \`value\` from 0 (empty) to 1 (full), \`label\` names the bar for screen readers and defaults to the tooltip. 1 to ${PLUGIN_STATUS_BAR_METER_LIMIT} in the manifest; \`statusBar.update\` also takes \`[]\`, which removes them.`

// Why a manifest needs one: an older Orca refuses the key even when empty, and the engine floor
// ignores empty lists, so an empty `meters` would slip past `engines.orca`.
function pluginStatusBarMetersField(minimum: 0 | 1) {
  return z
    .array(pluginStatusBarMeterSchema)
    .min(minimum)
    .max(PLUGIN_STATUS_BAR_METER_LIMIT)
    .optional()
    .meta(
      pluginFieldDoc(METERS_DOC, PLUGIN_STATUS_BAR_METERS_SINCE, [
        [
          { value: 0.25, label: '5h window' },
          { value: 0.9, label: '7d window' }
        ]
      ])
    )
}

export const pluginStatusBarItemContributionSchema = lazyZodSchema(() =>
  z
    .object({
      id: pluginIdSchema.meta(
        pluginFieldDoc(
          "Item id, unique among this plugin's status bar items; `statusBar.update` names it.",
          SINCE,
          ['blocked-count']
        )
      ),
      ...pluginStatusBarItemDisplayFields,
      meters: pluginStatusBarMetersField(1),
      command: pluginCommandIdSchema
        .optional()
        .meta(
          pluginFieldDoc(
            'Id of a command this plugin contributes in `contributes.commands`, run when the item is pressed.',
            SINCE,
            ['guard.showLog']
          )
        )
    })
    .strict()
    .meta({
      id: 'StatusBarItemContribution',
      description:
        'An item in the status bar. Requires the `declarative` profile; a `trusted-worker` can change it with `statusBar.update`.'
    })
)

export type PluginStatusBarItemMeter = z.infer<typeof pluginStatusBarMeterSchema>

export type PluginStatusBarItemContribution = z.infer<typeof pluginStatusBarItemContributionSchema>

/** What `statusBar.update` sets; an absent field keeps its value, `visible: false` hides it. */
export const pluginStatusBarItemPatchSchema = lazyZodSchema(() =>
  z.strictObject({
    ...pluginStatusBarItemDisplayFields,
    meters: pluginStatusBarMetersField(0),
    visible: z.boolean().optional()
  })
)
export type PluginStatusBarItemPatch = z.infer<typeof pluginStatusBarItemPatchSchema>

export function validatePluginStatusBarItems(
  contributes: {
    commands: readonly { id: string }[]
    statusBarItems: readonly { id: string; command?: string }[]
  },
  ctx: RefinementCtx
): void {
  const ids = new Set<string>()
  const commands = new Set(contributes.commands.map((command) => command.id))
  for (const [index, item] of contributes.statusBarItems.entries()) {
    if (ids.has(item.id)) {
      ctx.addIssue({
        code: 'custom',
        path: ['contributes', 'statusBarItems', index],
        message: `duplicate statusBarItems id: ${item.id}`
      })
    }
    ids.add(item.id)
    if (item.command !== undefined && !commands.has(item.command)) {
      ctx.addIssue({
        code: 'custom',
        path: ['contributes', 'statusBarItems', index, 'command'],
        message: `unknown contributed command: ${item.command}`
      })
    }
  }
}
