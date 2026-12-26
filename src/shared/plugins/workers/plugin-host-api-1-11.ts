/** Release floor for host API 1.11 (the read-only `git.*` methods), for plugins that require it in
 *  `engines.orca`; the next release after 1.4.281. A fork build may ship it sooner, so a plugin
 *  should gate on `host.has('git.history')` rather than on this string alone. */
export const PLUGIN_HOST_API_1_11_SINCE = '1.4.282'
