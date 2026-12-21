/** Set to 1 only by the CDP smoke run: the UI shows a fixed machine instead of the real one. */
export const SMOKE_DISPLAY_ENV = 'QUIBO_SMOKE_DISPLAY'

export type SmokeDisplayConfig = { homeDir: string | null }

export const SMOKE_DISPLAY_HOSTNAME = 'smoke-mac'
export const SMOKE_DISPLAY_EMAIL = 'smoke@example.com'
const SMOKE_DISPLAY_HOME = '/Users/smoke'

export function readSmokeDisplayConfig(
  env: Record<string, string | undefined>
): SmokeDisplayConfig | null {
  return env[SMOKE_DISPLAY_ENV] === '1' ? { homeDir: env.HOME || env.USERPROFILE || null } : null
}

export function smokeDisplayPath(path: string, config: SmokeDisplayConfig | null): string {
  const home = config?.homeDir?.replace(/[\\/]+$/, '')
  if (!home || !path.startsWith(home)) {
    return path
  }
  const rest = path.slice(home.length)
  return rest === '' || /^[\\/]/.test(rest) ? `${SMOKE_DISPLAY_HOME}${rest}` : path
}
