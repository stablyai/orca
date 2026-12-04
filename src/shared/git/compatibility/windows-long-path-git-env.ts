const LONG_PATHS_PARAMETER = "'core.longpaths'='true'"
const LONG_PATHS_PARAMETER_RE = /(?:^|\s)'core\.longpaths'(?:=|$)/u

/**
 * Opt an agent pane's Git commands into paths past MAX_PATH without touching user config.
 *
 * Orca already passes `-c core.longpaths=true` to the Git calls it runs itself on Windows, but an
 * agent CLI runs Git on its own: Codex updates a marketplace inside its CODEX_HOME, where the
 * staging directory alone is close to 150 characters, so the checkout dies with "Filename too
 * long" before the plugin can land (#50964).
 *
 * Carries the setting as the scalar `GIT_CONFIG_PARAMETERS` entry on purpose. The indexed
 * `GIT_CONFIG_COUNT`/`KEY_n`/`VALUE_n` protocol reads better, but agent CLIs scrub KEY/TOKEN names
 * out of the environment they hand their subprocesses: the KEY entries vanish, COUNT stays, and
 * Git then refuses every command (#26594). A caller's own value, including `core.longpaths=false`,
 * wins; an existing parameters value is kept and appended to.
 */
export function applyWindowsLongPathGitEnv(
  env: NodeJS.ProcessEnv,
  opts: { launchAgent?: string; platform?: NodeJS.Platform; isWsl?: boolean } = {}
): boolean {
  if (
    opts.launchAgent === undefined ||
    (opts.platform ?? process.platform) !== 'win32' ||
    opts.isWsl === true
  ) {
    return false
  }
  const current = env.GIT_CONFIG_PARAMETERS
  if (!current) {
    env.GIT_CONFIG_PARAMETERS = LONG_PATHS_PARAMETER
    return true
  }
  if (LONG_PATHS_PARAMETER_RE.test(current)) {
    return true
  }
  env.GIT_CONFIG_PARAMETERS = `${current} ${LONG_PATHS_PARAMETER}`
  return true
}
