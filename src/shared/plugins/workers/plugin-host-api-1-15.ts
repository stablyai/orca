/** Release floor for host API 1.15 (the plugin Git write methods), for plugins that require it in
 *  `engines.orca`; provisional while the change is on a fork branch — the next release after
 *  1.4.285. A fork build may ship it sooner, so a plugin should gate on `host.has('git.fetch')`
 *  rather than on this string alone. */
export const PLUGIN_HOST_API_1_15_SINCE = '1.4.286'
