/** Reject empty names, `=`, and NUL, which cannot form valid POSIX/Windows `NAME=VALUE` entries. */
export function isValidEnvironmentVariableName(name: string): boolean {
  return name.length > 0 && !name.includes('=') && !name.includes('\0')
}

/** Reads an env var case-insensitively on Windows and exact-case elsewhere. */
export function readEnvironmentVariable(
  env: Readonly<Record<string, string | undefined>>,
  name: string,
  platform: NodeJS.Platform = process.platform
): string | undefined {
  if (env[name] !== undefined) {
    return env[name]
  }
  if (platform !== 'win32') {
    return undefined
  }
  const upper = name.toUpperCase()
  for (const key of Object.keys(env)) {
    if (key.toUpperCase() === upper && env[key] !== undefined) {
      return env[key]
    }
  }
  return undefined
}

/** Let explicit account-home selectors replace inherited Windows aliases without rewriting their spelling. */
export function removeInheritedHomeEnvironmentAliases(
  inherited: NodeJS.ProcessEnv,
  explicit: Readonly<NodeJS.ProcessEnv> | undefined,
  platform: NodeJS.Platform = process.platform
): void {
  if (platform !== 'win32' || !explicit) {
    return
  }
  const homes = new Set([
    'HOME',
    'USERPROFILE',
    'CLAUDE_CONFIG_DIR',
    'CODEX_HOME',
    'ORCA_CODEX_HOME'
  ])
  const overridden = new Set(
    Object.keys(explicit)
      .map((key) => key.toUpperCase())
      .filter((key) => homes.has(key))
  )
  for (const key of Object.keys(inherited)) {
    if (overridden.has(key.toUpperCase())) {
      delete inherited[key]
    }
  }
}

/** Windows children select the first sorted alias, so configured names must replace every alias. */
export function overlayEnvironmentVariables<T extends string | undefined>(
  base: Readonly<Record<string, T>>,
  overrides: Readonly<Record<string, T>> | undefined,
  platform: NodeJS.Platform
): Record<string, T> {
  if (platform !== 'win32') {
    return { ...base, ...overrides }
  }
  const normalized: Record<string, T> = {}
  for (const [key, value] of Object.entries(overrides ?? {})) {
    normalized[key.toUpperCase()] = value
  }
  const overlaid = new Set(Object.keys(normalized))
  const merged = { ...base }
  for (const key of Object.keys(merged)) {
    if (overlaid.has(key.toUpperCase())) {
      delete merged[key]
    }
  }
  return { ...merged, ...normalized }
}

/** Apply launch-env overrides and clear their written keys from `envToDelete` so a later finalize step keeps them. */
export function overlayLaunchEnvironment(
  base: { env: Readonly<Record<string, string>>; envToDelete: readonly string[] },
  platform: NodeJS.Platform,
  ...overlays: readonly (Readonly<Record<string, string>> | undefined)[]
): { env: Record<string, string>; envToDelete: string[] } {
  let env: Record<string, string> = { ...base.env }
  const writtenKeys = new Set<string>()
  for (const overrides of overlays) {
    if (!overrides) {
      continue
    }
    const keys = Object.keys(overrides)
    if (keys.length === 0) {
      continue
    }
    env = overlayEnvironmentVariables(env, overrides, platform)
    // Match exact written keys (uppercased on Windows) so differently-cased stale aliases stay in `envToDelete`.
    for (const key of keys) {
      writtenKeys.add(platform === 'win32' ? key.toUpperCase() : key)
    }
  }
  return {
    env,
    envToDelete:
      writtenKeys.size === 0
        ? [...base.envToDelete]
        : base.envToDelete.filter((key) => !writtenKeys.has(key))
  }
}
