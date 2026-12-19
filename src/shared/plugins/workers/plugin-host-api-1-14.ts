/** Release floor for host API 1.14 (the configured Git remotes of a workspace), for plugins that
 *  require it in `engines.orca`; provisional while the change is on a fork branch — the next
 *  release after 1.4.284. A fork build may ship it sooner, so a plugin should gate on
 *  `host.has('git.remotes')` rather than on this string alone. */
export const PLUGIN_HOST_API_1_14_SINCE = '1.4.285'
