// DSH 0.2 accepts positional profiles; community dsh-tui/dst choose their own TUI profile.

/** Profiles that boot something other than the interactive terminal UI. */
const NON_INTERACTIVE_PROFILES = new Set([
  'web',
  'headless',
  'sdk',
  'sdk-minimal',
  'acp',
  'desktop'
])

/** Plugin management never boots an interactive pane. */
const SUBCOMMANDS = new Set(['plugin'])

/** Launcher flags that print a composed config and exit. */
const DUMP_FLAGS = new Set(['--dump-config', '--dump-default-config', '--dump-config-schema'])

/** Binaries that always boot `--profile dsh-tui` and forward the rest to the terminal app. */
const TUI_LAUNCHER_NAMES = new Set(['dsh-tui', 'dst'])

const PROGRAM_EXTENSION_RE = /\.(?:exe|cmd|bat|ps1|js|mjs|cjs)$/

function programBasename(token: string | undefined): string {
  const unquoted = token?.trim().replace(/^["']|["']$/g, '') ?? ''
  const basename = unquoted.split(/[\\/]/).pop() ?? unquoted
  return basename.toLowerCase().replace(PROGRAM_EXTENSION_RE, '')
}

function readOptionValue(tokens: readonly string[], index: number, option: string): string | null {
  const token = tokens[index]
  if (token === undefined) {
    return null
  }
  if (token.startsWith(`${option}=`)) {
    return token.slice(option.length + 1)
  }
  return token === option ? (tokens[index + 1] ?? null) : null
}

/** Launcher flags that take a value, so the token after them is never an app argument. */
const LAUNCHER_FLAGS_WITH_VALUE = new Set(['--profile', '--from-default-profile', '--patch'])

/** Valueless launcher flags. */
const LAUNCHER_FLAGS = new Set(['-V', '--version', '-h', '--help', ...DUMP_FLAGS])

function flagName(token: string): string {
  return token.split('=', 1)[0]
}

function isLauncherToken(token: string): boolean {
  return LAUNCHER_FLAGS.has(token) || LAUNCHER_FLAGS_WITH_VALUE.has(flagName(token))
}

/** Read launcher tokens only; after its first unrecognized token, free-form app prompts/session IDs cannot be interpreted as launcher flags. */
export function isDshNonInteractiveCommand(tokens: readonly string[]): boolean {
  if (TUI_LAUNCHER_NAMES.has(programBasename(tokens[0]))) {
    return false
  }
  let index = 1
  let profile: string | null = null
  let defaultProfile: string | null = null
  const first = tokens[index]
  if (first !== undefined && !first.startsWith('-')) {
    if (SUBCOMMANDS.has(first)) {
      return true
    }
    profile = first
    index += 1
  }
  for (; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (DUMP_FLAGS.has(token)) {
      return true
    }
    if (!isLauncherToken(token)) {
      break
    }
    const explicitProfile = readOptionValue(tokens, index, '--profile')
    if (explicitProfile !== null && profile === null) {
      profile = explicitProfile
    }
    // --from-default-profile replaces the named profile with that shipped template, so the template boots.
    const template = readOptionValue(tokens, index, '--from-default-profile')
    if (template !== null) {
      defaultProfile = template
    }
    if (LAUNCHER_FLAGS_WITH_VALUE.has(token)) {
      index += 1
    }
  }
  return (
    (profile !== null && NON_INTERACTIVE_PROFILES.has(profile)) ||
    (defaultProfile !== null && NON_INTERACTIVE_PROFILES.has(defaultProfile))
  )
}
