export const ORCA_OS_CA_POLICY_SET_ENV = 'ORCA_OS_CA_POLICY_SET'

// Matches Node/Bun CA policy and config-file flags (`_` is interchangeable with `-`); a false match only skips.
export const CA_POLICY_FLAG_RE =
  /(?:^|[\s"'])--(?:(?:no[-_])?use[-_](?:system|bundled|openssl)[-_]ca|experimental[-_](?:default[-_])?config[-_]file)(?=$|[\s="'])/

export function hasCaPolicyFlagInOptionString(value: string | undefined): boolean {
  return Boolean(value && CA_POLICY_FLAG_RE.test(value.replaceAll('"', '')))
}

export function hasCaPolicyFlagInArgs(args: readonly string[]): boolean {
  return args.some((arg) => CA_POLICY_FLAG_RE.test(arg))
}

/** True when a stripped env option key (e.g. BUN_OPTIONS) or parent execArgv carries a CA/config policy flag. */
export function hasStrippedCaPolicy(
  env: NodeJS.ProcessEnv,
  strippedKeys: readonly string[],
  parentExecArgv: readonly string[] = []
): boolean {
  if (env[ORCA_OS_CA_POLICY_SET_ENV] === '1') {
    return true
  }
  if (hasCaPolicyFlagInArgs(parentExecArgv)) {
    return true
  }
  const targetKeys = new Set(strippedKeys.map((key) => key.toUpperCase()))
  for (const [key, value] of Object.entries(env)) {
    if (targetKeys.has(key.toUpperCase()) && hasCaPolicyFlagInOptionString(value)) {
      return true
    }
  }
  return false
}
