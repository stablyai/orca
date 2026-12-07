/** Reject empty names, whitespace, control chars, and `=`, which POSIX/Windows split as `NAME=VALUE`. */
export function isValidEnvironmentVariableName(name: string): boolean {
  if (name.length === 0 || /\s/.test(name)) {
    return false
  }
  for (let i = 0; i < name.length; i += 1) {
    const code = name.charCodeAt(i)
    if (code < 0x20 || code === 0x7f || code === 0x3d) {
      return false
    }
  }
  return true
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
