import {
  RUNTIME_SOURCE_ID_ENV,
  RUNTIME_SOURCE_INCARNATION_ENV,
  RUNTIME_SOURCE_PROFILE_PATH_ENV
} from '../../remote-runtime/host-catalog/runtime-source-env'

/** Host path and interop variables that must not cross into WSL via WSLENV. */
export const WSLENV_EXCLUDED_KEYS: ReadonlySet<string> = new Set([
  'PATH',
  'HOME',
  'TMP',
  'TEMP',
  'WSLENV',
  'WSL_UTF8'
])

/** A Windows launch environment is a plain object after a spread. Only the container key is
 * case-insensitive: the names it sends to the guest keep their spelling and flags. */
export function addWslEnvKeys(
  env: Record<string, string | undefined>,
  keys: readonly string[]
): void {
  let existing = env.WSLENV
  for (const key of Object.keys(env)) {
    if (key === 'WSLENV' || key.toUpperCase() !== 'WSLENV') {
      continue
    }
    const value = env[key]
    delete env[key]
    if (value !== undefined) {
      existing = existing === undefined ? value : `${existing}:${value}`
    }
  }

  // An explicit empty list opts out of inheritance. A name may repeat: WSL reads each entry's flags.
  const tokens = (existing ?? process.env.WSLENV ?? '').split(':').filter(Boolean)
  const names = new Set(tokens.map((token) => token.split('/')[0]))
  for (const key of keys) {
    const name = key.split('/')[0]
    if (!names.has(name)) {
      tokens.push(key)
      names.add(name)
    }
  }
  env.WSLENV = tokens.join(':')
}

/** Strip named variables from WSL forwarding while keeping other entries and their flags. */
export function removeWslEnvKeys(env: NodeJS.ProcessEnv, keys: readonly string[]): void {
  if (!keys.length) {
    return
  }
  const removed = new Set(keys.map((name) => name.toUpperCase()))
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === 'WSLENV' && env[key] !== undefined) {
      env[key] = env[key]
        .split(':')
        .filter((entry) => !removed.has((entry.split('/')[0] ?? '').toUpperCase()))
        .join(':')
    }
  }
}

// The runtime-source stamp travels with the handle so a guest CLI on another runtime is fenced off.
const PANE_IDENTITY_WSLENV_KEYS = [
  'ORCA_TERMINAL_HANDLE',
  RUNTIME_SOURCE_ID_ENV,
  RUNTIME_SOURCE_INCARNATION_ENV,
  RUNTIME_SOURCE_PROFILE_PATH_ENV
] as const

/** A Windows shell can spawn WSL tools that inherit only WSLENV-listed variables. */
export function addTerminalHandleToWslEnv(env: Record<string, string | undefined>): void {
  if (!env.ORCA_TERMINAL_HANDLE) {
    return
  }
  addWslEnvKeys(
    env,
    PANE_IDENTITY_WSLENV_KEYS.filter((key) => env[key]).map((key) => `${key}/u`)
  )
}
