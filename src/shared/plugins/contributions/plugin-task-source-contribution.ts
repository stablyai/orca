import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { safePluginDisplayText } from '../manifest/plugin-display-text'
import { pluginIdSchema, pluginRelativePathSchema } from '../manifest/plugin-manifest-fields'
import {
  pluginFieldDoc,
  pluginPathFieldDoc,
  PLUGIN_SOURCE_MODULES_SINCE,
  PLUGIN_TASK_SOURCES_SINCE
} from '../manifest/plugin-schema-field-docs'
import {
  PLUGIN_PANEL_UI_KINDS,
  PLUGIN_PANEL_WHEN_HIDDEN,
  pluginPanelIconSchema
} from './plugin-panel-contribution'

export const PLUGIN_TASK_SOURCE_LIMIT = 16

const COMPONENTS_TASK_SOURCE_ENTRY = /\.(?:m?js|tsx?|mts|jsx)$/i
// Matches hostname (or IPv4) with optional :port, no scheme, credentials, path or whitespace.
// Explicit A-Z ensures published JSON Schema patterns (which lack regex flags) match runtime validation.
const REPO_HOST_RE = /^[A-Za-z0-9](?:[A-Za-z0-9.-]*[A-Za-z0-9])?(?::[1-9]\d{0,4})?$/

export const pluginTaskSourceRepoHostSchema = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(255)
    .regex(REPO_HOST_RE, 'must be a bare host name with optional port (for example, git.woa.com)')
    .transform((value) => value.toLowerCase())
)

export const pluginTaskSourceContributionSchema = lazyZodSchema(() =>
  z
    .object({
      id: pluginIdSchema.meta(
        pluginFieldDoc(
          "Task source id, unique among this plugin's task sources. The reserved names `constructor` and `prototype` are refused.",
          PLUGIN_TASK_SOURCES_SINCE,
          ['gongfeng']
        )
      ),
      title: safePluginDisplayText(z.string().min(1).max(256)).meta(
        pluginFieldDoc(
          'Label shown on the Tasks source bar button and its tooltip.',
          PLUGIN_TASK_SOURCES_SINCE,
          ['Gongfeng']
        )
      ),
      icon: pluginPanelIconSchema
        .optional()
        .meta(
          pluginFieldDoc(
            'Icon shown in the Tasks source bar. Defaults to `puzzle`. Accepts a built-in panel icon name or an inline SVG path icon.',
            PLUGIN_TASK_SOURCES_SINCE,
            ['branch']
          )
        ),
      entry: pluginRelativePathSchema.meta(
        pluginPathFieldDoc(
          `What the task source runs inside the Tasks page: an HTML page for \`ui: "html"\`, or a \`.js\`/\`.mjs\` module for \`ui: "components"\`. Either may instead be a \`.ts\`/\`.tsx\`/\`.mts\`/\`.jsx\` file, which Orca transpiles on load (needs \`engines.orca\` \`>=${PLUGIN_SOURCE_MODULES_SINCE}\`).`,
          PLUGIN_TASK_SOURCES_SINCE,
          ['dist/task-source.tsx']
        )
      ),
      ui: z
        .enum(PLUGIN_PANEL_UI_KINDS)
        .optional()
        .meta(
          pluginFieldDoc(
            'How the task source draws its UI. `html` (default) renders `entry` in an isolated frame; `components` runs `entry` as a hidden module and Orca renders its component tree natively.',
            PLUGIN_TASK_SOURCES_SINCE,
            ['components']
          )
        ),
      whenHidden: z
        .enum(PLUGIN_PANEL_WHEN_HIDDEN)
        .optional()
        .meta(
          pluginFieldDoc(
            'Whether an `html` task source keeps its frame alive while another task source is selected. `close` (default) unloads it; `keep` retains it.',
            PLUGIN_TASK_SOURCES_SINCE,
            ['keep']
          )
        ),
      repoHosts: z
        .array(pluginTaskSourceRepoHostSchema)
        .max(32)
        .optional()
        .meta(
          pluginFieldDoc(
            'Git hosting domains this task source serves (for example, `["git.woa.com"]`). Orca uses this to suggest or fall back to this task source when selected repos use a matching remote host.',
            PLUGIN_TASK_SOURCES_SINCE,
            [['git.woa.com']]
          )
        ),
      fallback: z
        .boolean()
        .optional()
        .meta(
          pluginFieldDoc(
            'When true, Orca offers this task source as a fallback when a built-in Git host source has no eligible repos or fails to load.',
            PLUGIN_TASK_SOURCES_SINCE,
            [true]
          )
        )
    })
    .strict()
    .refine(
      (source) => source.ui !== 'components' || COMPONENTS_TASK_SOURCE_ENTRY.test(source.entry),
      {
        path: ['entry'],
        message:
          'a components task source entry must be a .js, .mjs, .ts, .tsx, .mts or .jsx module'
      }
    )
).meta({
  id: 'TaskSourceContribution',
  description:
    'A custom task source shown in the Tasks page. Requires the `sandboxed-ui` execution profile or higher.'
})

export type PluginTaskSourceContribution = z.infer<typeof pluginTaskSourceContributionSchema>
