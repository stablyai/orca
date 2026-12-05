import { z } from 'zod'
import { pluginIdSchema } from '../manifest/plugin-manifest-fields'
import { pluginFieldDoc, PLUGIN_PANEL_PLACEMENT_SINCE } from '../manifest/plugin-schema-field-docs'

/** Where a panel lives; an enum so a later place (a page) is additive. */
export const PLUGIN_PANEL_PLACEMENTS = ['sidebar', 'tab'] as const
export type PluginPanelPlacement = (typeof PLUGIN_PANEL_PLACEMENTS)[number]

/** What a tab panel works on; the same two words as a command's `when`. */
export const PLUGIN_PANEL_SCOPES = ['global', 'workspace'] as const
export type PluginPanelScope = (typeof PLUGIN_PANEL_SCOPES)[number]

/** What a `workspace` panel must hold: the capability reading the focused workspace needs. */
export const PLUGIN_PANEL_WORKSPACE_SCOPE_CAPABILITY = 'workspace:read'

const SINCE = PLUGIN_PANEL_PLACEMENT_SINCE

/** The panel contribution's placement fields. Why a function: no schema is built at module load. */
export function pluginPanelPlacementFields() {
  return {
    placement: z
      .enum(PLUGIN_PANEL_PLACEMENTS)
      .optional()
      .meta(
        pluginFieldDoc(
          "Where the panel lives. `sidebar` (default) is the right sidebar. `tab` is a tab in the central area of a workspace: the panel is offered in the tab strip's `+` menu, its `title` and `icon` are also the tab's, and a workspace shows at most one tab of it. A panel lives in one place.",
          SINCE,
          ['tab']
        )
      ),
    scope: z
      .enum(PLUGIN_PANEL_SCOPES)
      .optional()
      .meta(
        pluginFieldDoc(
          `What a \`tab\` panel works on. \`workspace\`: Orca tells the panel the id of the workspace its tab was opened in, which stays the same for the life of the tab even while another workspace is in front; it needs the \`${PLUGIN_PANEL_WORKSPACE_SCOPE_CAPABILITY}\` capability. \`global\` (default): the panel is told nothing about the workspace. Read only on a \`tab\` panel: on any other panel it is ignored, with a warning.`,
          SINCE,
          ['workspace']
        )
      )
  }
}

/** The status bar item's `panel` field. Why a function: no schema is built at module load. */
export function pluginStatusBarItemPanelField() {
  return {
    panel: pluginIdSchema
      .optional()
      .meta(
        pluginFieldDoc(
          'Id of a panel this plugin contributes in `contributes.panels`, shown where it lives when the item is pressed: a `tab` panel opens, or comes to the front, in the active workspace; a sidebar panel opens the right sidebar on it. An item names a `command` or a `panel`, not both.',
          SINCE,
          ['board']
        )
      )
  }
}
