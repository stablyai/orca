import {
  RUNTIME_SOURCE_ID_ENV,
  RUNTIME_SOURCE_INCARNATION_ENV,
  RUNTIME_SOURCE_PROFILE_PATH_ENV
} from '../../remote-runtime/host-catalog/runtime-source-env'

function readProcessWslEnv(): string | undefined {
  for (const key of Object.keys(process.env)) {
    if (key.toLowerCase() === 'wslenv' && typeof process.env[key] === 'string') {
      return process.env[key]
    }
  }
  return undefined
}

export function addWslEnvKeys(
  env: Record<string, string | undefined>,
  keys: readonly string[]
): void {
  const existingKeys = Object.keys(env).filter((key) => key.toLowerCase() === 'wslenv')
  const existingValues = existingKeys
    .map((key) => env[key])
    .filter((value): value is string => typeof value === 'string')
  const existing =
    existingValues.length > 0 ? existingValues.join(':') : (readProcessWslEnv() ?? '')
  // Windows env keys are case-insensitive; collapse case variants so spawn never sees duplicate WSLENV entries.
  for (const key of existingKeys) {
    if (key !== 'WSLENV') {
      delete env[key]
    }
  }

  const tokens: string[] = []
  const tokenNames = new Set<string>()
  for (const token of existing.split(':')) {
    if (!token) {
      continue
    }
    const name = token.split('/')[0]
    if (!tokenNames.has(name)) {
      tokens.push(token)
      tokenNames.add(name)
    }
  }

  for (const key of keys) {
    // Compare by name so a flagged key never duplicates or rewrites an existing entry.
    const name = key.split('/')[0]
    if (!tokenNames.has(name)) {
      tokens.push(key)
      tokenNames.add(name)
    }
  }

  env.WSLENV = tokens.join(':')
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
