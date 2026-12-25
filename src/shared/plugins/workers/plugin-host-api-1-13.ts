/** Release floor for host API 1.13 (opening a file's diff in an editor tab), for plugins that
 *  require it in `engines.orca`; the next release after 1.4.283. A fork build may ship it sooner,
 *  so a plugin should gate on `host.has('editor.openDiff')` rather than on this string alone. */
export const PLUGIN_HOST_API_1_13_SINCE = '1.4.284'
