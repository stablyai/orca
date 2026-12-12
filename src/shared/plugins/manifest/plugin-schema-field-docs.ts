/** First release that read plugins: manifest v1, its first seven contribution points, every
 *  capability, event and built-in command action of that era. */
export const PLUGIN_SCHEMA_SINCE_V1 = '1.4.160'
/** First release planned to read manifest v2, the v2 catalog and their new fields. */
export const PLUGIN_MANIFEST_V2_SINCE = '1.4.245'
/** First release that derives the publisher, so a format 2 manifest may leave `publisher` out. */
export const PLUGIN_DERIVED_PUBLISHER_SINCE = '1.4.246'
/** First release that reads panel `ui` (`components` panels) and the extended icon set. */
export const PLUGIN_PANEL_UI_SINCE = '1.4.246'
/** First release whose components panels draw catalog 2 (`ui.catalog` 2: Table, Tree, Tabs, ...). */
export const PLUGIN_COMPONENTS_CATALOG_2_SINCE = '1.4.247'
/** First release whose components panels draw catalog 4 (`ui.catalog` 4: Box). */
export const PLUGIN_COMPONENTS_CATALOG_4_SINCE = '1.4.248'
/** Build-less `.ts/.tsx/.mts/.jsx` panel and editor files ship with components panels. */
export const PLUGIN_SOURCE_MODULES_SINCE = PLUGIN_PANEL_UI_SINCE
/** Panels reach their worker, storage, settings and events; `contributes.settings` arrives. */
export const PLUGIN_PANEL_BRIDGE_SINCE = PLUGIN_PANEL_UI_SINCE
/** First release that reads `customEditors[].frame`, so an editor can require isolated frames. */
export const PLUGIN_EDITOR_FRAME_SINCE = '1.4.248'
/** First release that runs `contributes.hooks` and `orca.hooks.on`. */
export const PLUGIN_HOOKS_SINCE = '1.4.248'
/** Workers act on workspaces, terminals and agents: `workspace:write`, `terminal:read`, `agent:launch`. */
export const PLUGIN_HOST_ACTIONS_SINCE = '1.4.248'
/** Source-only features receive a numeric floor when maintainers assign their first release. */
export const PLUGIN_UNRELEASED_SINCE = 'unreleased'
/** Components panels embedded in Settings > Integrations; no published release supports them. */
export const PLUGIN_SETTINGS_PANEL_SINCE = PLUGIN_UNRELEASED_SINCE
/** First release that plays an app theme's `background.videoPath`. */
export const PLUGIN_THEME_VIDEO_BACKGROUND_SINCE = '1.4.254'
/** First release that draws a panel `icon` given as inline SVG path data. */
export const PLUGIN_PANEL_PATH_ICON_SINCE = '1.4.274'
/** First release that reads panel `whenHidden`, so an html panel can keep its page while hidden. */
export const PLUGIN_PANEL_WHEN_HIDDEN_SINCE = '1.4.291'

type PluginFieldDoc = {
  description: string
  'x-orca-since': string
  examples?: unknown[]
}

// Why one suffix: these rules are enforced at runtime only (a pattern cannot express them), so
// every path field states them where an editor shows the field.
export const PLUGIN_PATH_RUNTIME_RULES =
  'Relative to the plugin root; `..` segments and Windows device names such as `CON` are refused.'

/** pluginFieldDoc for a plugin-relative path field. */
export function pluginPathFieldDoc(
  description: string,
  since: string,
  examples?: readonly unknown[]
): PluginFieldDoc {
  return pluginFieldDoc(`${description} ${PLUGIN_PATH_RUNTIME_RULES}`, since, examples)
}

/** Metadata the published JSON Schema and the author reference render for one field. */
export function pluginFieldDoc(
  description: string,
  since: string,
  examples?: readonly unknown[]
): PluginFieldDoc {
  return examples
    ? { description, 'x-orca-since': since, examples: [...examples] }
    : { description, 'x-orca-since': since }
}
