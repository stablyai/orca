/** Release floor for host API 1.12 (per-commit statistics in `git.history`), for plugins that
 *  require it in `engines.orca`; the next release after 1.4.282. A fork build may ship it sooner,
 *  so a plugin should gate on `orca.api.minor` rather than on this string alone. */
export const PLUGIN_HOST_API_1_12_SINCE = '1.4.283'
