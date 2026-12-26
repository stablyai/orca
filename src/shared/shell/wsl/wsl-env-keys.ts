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

  // An explicit empty list opts out of inheritance. Keep the first flags for each name.
  const tokens: string[] = []
  const names = new Set<string>()
  for (const entry of [...(existing ?? process.env.WSLENV ?? '').split(':'), ...keys]) {
    const name = entry.split('/')[0]
    if (name && !names.has(name)) {
      tokens.push(entry)
      names.add(name)
    }
  }
  env.WSLENV = tokens.join(':')
}
