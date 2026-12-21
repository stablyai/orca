import { z } from 'zod'
import { pluginIdSchema } from '../manifest/plugin-manifest-fields'
import {
  PLUGIN_STATUS_BAR_PATH_ICON_SINCE,
  pluginStatusBarItemPatchSchema
} from '../contributions/plugin-status-bar-item-contribution'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'

const statusBarUpdateParams = lazyZodSchema(() =>
  z.strictObject({
    id: pluginIdSchema,
    ...pluginStatusBarItemPatchSchema.shape
  })
)
const statusBarUpdateResult = lazyZodSchema(() => z.object({ ok: z.literal(true) }))

/** The plugin's own status bar items; spread into PLUGIN_HOST_API. */
export const PLUGIN_STATUS_BAR_API = {
  'statusBar.update': spec({
    summary: `Changes one of the plugin's \`contributes.statusBarItems\` (named by \`id\`): fields given replace their current value, \`visible: false\` hides it. Desktop app only; lasts until Orca restarts, and is hidden while the plugin is disabled. A plugin with \`main\` and status bar items has its worker started when it is enabled and kept running while it stays enabled, so a worker can poll and update its items without an event or a hook. An object \`icon\` (an inline SVG path) needs Orca ${PLUGIN_STATUS_BAR_PATH_ICON_SINCE} or later; older hosts refuse it with \`invalid_params\`.`,
    since: 2,
    scope: 'plugin-private',
    capability: null,
    // Why not audited: it only redraws the plugin's own item, possibly many times a minute.
    mutation: false,
    surfaces: WORKER_ONLY,
    params: statusBarUpdateParams,
    result: statusBarUpdateResult
  })
}
