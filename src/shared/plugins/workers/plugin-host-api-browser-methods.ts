import { z } from 'zod'
import { lazyZodSchema } from '../../schema/lazy-zod-schema'
import { BROWSER_TAB_SPLIT_DIRECTIONS } from '../../browser/workspaces/browser-tab-split-direction'
import {
  PLUGIN_HOST_ID_MAX_LENGTH,
  pluginWorkspaceIdSchema
} from './plugin-host-api-workspace-methods'
import { spec, WORKER_ONLY } from './plugin-host-method-spec'

/** Host API 1.12: open a URL in a browser tab as a person does, never marked as an agent's. */

const PLUGIN_BROWSER_URL_MAX_LENGTH = 8192

/** Only web pages: a plugin opens a URL for the person, not a local file or script. */
function isPluginBrowserUrl(raw: string): boolean {
  try {
    const { protocol } = new URL(raw)
    return protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

const browserOpenParams = lazyZodSchema(() =>
  z.strictObject({
    workspaceId: pluginWorkspaceIdSchema,
    /** The page to show; must be an `http:` or `https:` URL. */
    url: z
      .string()
      .min(1)
      .max(PLUGIN_BROWSER_URL_MAX_LENGTH)
      .refine(isPluginBrowserUrl, 'url must be an http: or https: URL'),
    /** Where a new tab goes beside the active one; absent opens a plain tab. */
    split: z.enum(BROWSER_TAB_SPLIT_DIRECTIONS).optional(),
    /** Shows the tab in Orca's window; default false leaves the window where it is. */
    focus: z.boolean().optional()
  })
)
const browserOpenResult = lazyZodSchema(() =>
  z.object({
    /** The tab showing the URL: the one switched to, or the new one. */
    browserPageId: z.string().min(1).max(PLUGIN_HOST_ID_MAX_LENGTH),
    /** True when a tab of the workspace already showed the URL and Orca switched to it. */
    reused: z.boolean()
  })
)

export const PLUGIN_BROWSER_ACTIONS_API = {
  'browser.open': spec({
    summary:
      "Opens a URL in a browser tab of a workspace, as a person opening it: the tab is not marked as agent-driven. A tab of the workspace already showing the same URL (spelling normalized) is switched to instead, with `reused` true; otherwise a new tab is opened, split beside the active one when `split` is given. `focus` shows the tab in Orca's window without steering paired clients.",
    since: 12,
    scope: 'any-workspace',
    capability: 'workspace:write',
    mutation: true,
    surfaces: WORKER_ONLY,
    params: browserOpenParams,
    result: browserOpenResult
  })
}
