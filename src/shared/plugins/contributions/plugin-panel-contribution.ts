import { z } from 'zod'
import { safePluginDisplayText } from '../manifest/plugin-display-text'
import { pluginIdSchema, pluginRelativePathSchema } from '../manifest/plugin-manifest-fields'
import { PLUGIN_ENUM_SINCE_KEY } from '../manifest/plugin-engine-floor-keys'
import {
  pluginPathFieldDoc,
  pluginFieldDoc,
  PLUGIN_PANEL_PATH_ICON_SINCE,
  PLUGIN_PANEL_WHEN_HIDDEN_SINCE,
  PLUGIN_PANEL_MOBILE_SINCE,
  PLUGIN_PANEL_UI_SINCE,
  PLUGIN_SCHEMA_SINCE_V1,
  PLUGIN_SOURCE_MODULES_SINCE
} from '../manifest/plugin-schema-field-docs'
import {
  PLUGIN_PANEL_PATH_ICON_DEFAULT_VIEW_BOX,
  PLUGIN_PANEL_PATH_ICON_MAX_LENGTH,
  PLUGIN_PANEL_PATH_ICON_STROKE_VIEW_BOX_MAX,
  pluginPanelPathIconSchema
} from './plugin-panel-path-icon'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

export const PLUGIN_PANEL_LIMIT = 64

/** Icons a panel (and a component panel's controls) may name; the renderer bundles exactly
 *  these. One vocabulary for manifests and components. Grow additively, with a since below. */
export const PLUGIN_PANEL_ICONS = [
  'activity',
  'bar-chart-3',
  'bell',
  'blocks',
  'book',
  'bot',
  'bug',
  'calendar',
  'cloud',
  'code',
  'database',
  'file-text',
  'flag',
  'folder',
  'gauge',
  'globe',
  'hammer',
  'layers',
  'lightbulb',
  'package',
  'plug',
  'puzzle',
  'rocket',
  'star',
  'terminal',
  'wrench',
  'zap',
  'add',
  'remove',
  'delete',
  'edit',
  'refresh',
  'search',
  'settings',
  'check',
  'close',
  'info',
  'warning',
  'error',
  'open-external',
  'copy',
  'download',
  'upload',
  'play',
  'pause',
  'stop',
  'more',
  'expand',
  'collapse',
  'next',
  'filter',
  'branch',
  'file',
  'agent',
  'link'
] as const

/** Icons added after the first set; older Orcas refuse them, so they raise the engine floor. */
const PLUGIN_PANEL_ICON_SINCE: Record<string, string> = Object.fromEntries(
  PLUGIN_PANEL_ICONS.slice(PLUGIN_PANEL_ICONS.indexOf('add')).map((name) => [
    name,
    PLUGIN_PANEL_UI_SINCE
  ])
)

export type PluginPanelIconName = (typeof PLUGIN_PANEL_ICONS)[number]

const PANEL_ICON_BY_FOLDED_NAME = new Map<string, PluginPanelIconName>(
  PLUGIN_PANEL_ICONS.map((name) => [name.replaceAll('-', ''), name])
)

/** Accepts both Lucide spellings (`file-text`, `FileText`); null for any other name. */
export function canonicalPluginPanelIcon(name: string): PluginPanelIconName | null {
  return PANEL_ICON_BY_FOLDED_NAME.get(name.replaceAll('-', '').toLowerCase()) ?? null
}

/** `html`: the entry is a web page in an isolated frame. `components`: the entry is a module whose
 *  component tree Orca draws with its own controls. */
export const PLUGIN_PANEL_UI_KINDS = ['html', 'components'] as const
/** What happens to a panel page while it is hidden; an enum so a later mode is additive. */
export const PLUGIN_PANEL_WHEN_HIDDEN = ['close', 'keep'] as const
/** Where a panel opens: a right-sidebar tab, or a full-width page with its own navigation icon. */
const PLUGIN_PANEL_PLACEMENTS = ['sidebar', 'page'] as const
/** First release that reads panel `placement`. */
export const PLUGIN_PANEL_PLACEMENT_SINCE = '1.4.330'
const COMPONENTS_PANEL_ENTRY = /\.(?:m?js|tsx?|mts|jsx)$/i

/** A built-in icon name, or (format 2) one inline SVG path drawn in the theme color. */
export const pluginPanelIconSchema = lazyZodSchema(() =>
  z.union([z.enum(PLUGIN_PANEL_ICONS), pluginPanelPathIconSchema])
)

export const pluginPanelContributionSchema = z
  .object({
    id: pluginIdSchema.meta(
      pluginFieldDoc(
        "Panel id, unique among this plugin's panels. The reserved names `constructor` and `prototype` are refused.",
        PLUGIN_SCHEMA_SINCE_V1,
        ['dashboard']
      )
    ),
    title: safePluginDisplayText(z.string().min(1).max(256)).meta(
      pluginFieldDoc('Title shown on the panel tab and its tooltip.', PLUGIN_SCHEMA_SINCE_V1, [
        'Dashboard'
      ])
    ),
    icon: pluginPanelIconSchema.optional().meta({
      ...pluginFieldDoc(
        `Icon shown in the right-sidebar activity bar. Defaults to \`puzzle\`. Either a built-in name, or (manifest format 2, needs \`engines.orca\` \`>=${PLUGIN_PANEL_PATH_ICON_SINCE}\`) an object with inline SVG path data that Orca draws in the theme color: \`path\` (required; up to ${PLUGIN_PANEL_PATH_ICON_MAX_LENGTH} characters of SVG path data starting with \`M\`, separated only by spaces, tabs, line breaks and commas), \`viewBox\` (\`"0 0 W H"\`, W and H from 1 to 1024; default \`"${PLUGIN_PANEL_PATH_ICON_DEFAULT_VIEW_BOX}"\`) and \`mode\` (\`stroke\`, the default, draws a 2-unit outline with round caps and joins like Lucide, which assumes a viewBox of about 24, so validation warns when W or H is above ${PLUGIN_PANEL_PATH_ICON_STROKE_VIEW_BOX_MAX}; \`fill\` fills the shape). Unknown keys are refused. SVG files are not supported. In format 2, an object icon that isn't a valid path icon, or a string ending in \`.svg\`, shows \`puzzle\` with a warning; any other value (a misspelled name, \`null\`, an array, a number or a boolean) is a manifest error. Format 1 shows \`puzzle\` with a warning for any icon that isn't a built-in name. Orca draws a single \`<path>\`: for an icon made of several \`<path>\` elements or other shapes (\`<circle>\`, \`<rect>\`, \`<line>\`), convert each shape to path commands and join every \`d\` into one \`path\`. Example: \`{ "path": "M4 4h16v16H4z", "mode": "stroke" }\`.`,

        PLUGIN_SCHEMA_SINCE_V1,
        ['database']
      ),
      [PLUGIN_ENUM_SINCE_KEY]: PLUGIN_PANEL_ICON_SINCE
    }),
    entry: pluginRelativePathSchema.meta(
      pluginPathFieldDoc(
        `What the panel runs: an HTML page for \`ui: "html"\`, a \`.js\`/\`.mjs\` module for \`ui: "components"\`. Either may instead be a \`.ts\`/\`.tsx\`/\`.mts\`/\`.jsx\` file, which Orca transpiles when it loads (needs \`engines.orca\` \`>=${PLUGIN_SOURCE_MODULES_SINCE}\`; an \`html\` panel then gets a generated page around it). It is trusted code: install panels you trust.`,
        PLUGIN_SCHEMA_SINCE_V1,
        ['dist/panel.html']
      )
    ),
    ui: z
      .enum(PLUGIN_PANEL_UI_KINDS)
      .optional()
      .meta(
        pluginFieldDoc(
          'How the panel draws its UI. `html` (default) shows `entry` as a web page in an isolated frame; `components` runs `entry` as a hidden module and Orca draws the component tree it returns with its own controls.',
          PLUGIN_PANEL_UI_SINCE,
          ['components']
        )
      ),
    whenHidden: z
      .enum(PLUGIN_PANEL_WHEN_HIDDEN)
      .optional()
      .meta(
        pluginFieldDoc(
          'What happens to the panel page while it is hidden (another sidebar tab is picked, or the sidebar is closed). `close` (default) closes the page; it loads again when the panel is shown. `keep` keeps the page running, so it comes back without reloading, with its scroll position and inputs. Only `html` panels keep a page: a `components` panel ignores `keep`, with a warning. `keep` is a hint, not a promise: Orca keeps only a few hidden pages and still closes one to make room for another, after it stays hidden for a long time, or when the plugin changes, is disabled or its page crashes. A closed page gets no notice, so save as you go. Do not rely on `document.visibilityState`, `visibilitychange` or slowed timers to learn that the panel is hidden: a kept page may see none of them and keep running at full speed, so keep its background work light. A kept page holds its memory the whole time, so use `keep` only when a reload loses something people care about.',
          PLUGIN_PANEL_WHEN_HIDDEN_SINCE,
          ['keep']
        )
      ),
    mobile: z
      .boolean()
      .optional()
      .meta(
        pluginFieldDoc(
          "Whether Orca Mobile lists this panel under Plugins for the computer it runs on. Off by default. Only `html` panels of a plugin with a worker (`trusted-worker`) show there: a `components` panel, or a panel of a plugin without a worker, ignores it, with a warning, because the phone's frame still resolves `dns-prefetch` and `preconnect` host names. On the phone the page runs as the browser client runs it, in a sandboxed frame with `connect-src 'none'`: `entry` must be one self-contained document (inline its CSS and scripts; relative files do not load), it calls its worker with `orca.plugin.request` and reads its store and settings as on desktop, but gets no worker posts (`orca.plugin.on`) or events, so poll instead; and it has no `orca.shell` or `orca.files`, since Orca cannot verify a press there.",
          PLUGIN_PANEL_MOBILE_SINCE,
          [true]
        )
      ),
    placement: z
      .enum(PLUGIN_PANEL_PLACEMENTS)
      .optional()
      .meta(
        pluginFieldDoc(
          'Where the panel opens. `sidebar` (default) is a tab in the right sidebar; `page` is a full-width page in the main window, with an icon Orca adds to its navigation and an entry in Back and Forward. A plugin can have one page. A page closes when the person leaves it, so `whenHidden` has no effect on it.',
          PLUGIN_PANEL_PLACEMENT_SINCE,
          ['page']
        )
      )
  })
  .strict()
  .refine((panel) => panel.ui !== 'components' || COMPONENTS_PANEL_ENTRY.test(panel.entry), {
    path: ['entry'],
    message: 'a components panel entry must be a .js, .mjs, .ts, .tsx, .mts or .jsx module'
  })
  .meta({
    id: 'PanelContribution',
    description:
      'A sidebar panel or a full page. Requires the `sandboxed-ui` execution profile or higher.'
  })

export type PluginPanelContribution = z.infer<typeof pluginPanelContributionSchema>
