/** Release floor for host API 1.17 (the plugin Git commit and commit-message generation methods),
 *  for plugins that require it in `engines.orca`; provisional while the change is on a fork
 *  branch — the next release after 1.4.386. A fork build may ship it sooner, so a plugin should
 *  gate on `host.has('git.commit')` rather than on this string alone. Once upstream merges the
 *  change, replace it with the release that ships it. */
export const PLUGIN_HOST_API_1_17_SINCE = '1.4.387'
