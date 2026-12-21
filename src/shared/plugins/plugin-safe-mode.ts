// Safe mode starts Orca with every plugin off for one session, without touching saved plugin choices.

/** The launch flag: `Orca --safe-mode`. */
export const PLUGIN_SAFE_MODE_FLAG = '--safe-mode'
/** The environment switch: `ORCA_SAFE_MODE=1`. */
export const PLUGIN_SAFE_MODE_ENV = 'ORCA_SAFE_MODE'
/** What main hands each window's preload, which can read neither env nor the app's argv. */
export const PLUGIN_SAFE_MODE_PRELOAD_ARG = '--orca-plugin-safe-mode'

const ENV_ON = new Set(['1', 'true', 'yes', 'on'])

export function isPluginSafeModeLaunch(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>
): boolean {
  return (
    argv.includes(PLUGIN_SAFE_MODE_FLAG) ||
    ENV_ON.has((env[PLUGIN_SAFE_MODE_ENV] ?? '').trim().toLowerCase())
  )
}
