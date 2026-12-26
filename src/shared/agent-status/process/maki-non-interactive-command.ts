import { optionName } from './print-mode-headless-command'

// maki 0.8.2 grammar: every subcommand exits or serves a protocol; only a bare command or a prompt opens the TUI.
const SUBCOMMANDS = new Set([
  'auth',
  'models',
  'session',
  'usage',
  'index',
  'mcp',
  'update',
  'rollback',
  'acp',
  'prompt',
  'migrate',
  'trust',
  'help'
])
const EXIT_OPTIONS = new Set(['-p', '--print', '-h', '--help', '-V', '--version'])
/** Text, paths and JSON: values that may contain spaces. */
const SPACED_VALUE_OPTIONS = new Set([
  '--system-prompt',
  '--append-system-prompt',
  '--image',
  // From here on: hidden in `maki --help`, accepted for Claude Code compatibility.
  '--tools',
  '--settings',
  '--add-dir',
  '--mcp-config',
  '--json-schema'
])
const VALUE_OPTIONS = new Set([
  ...SPACED_VALUE_OPTIONS,
  '-m',
  '--model',
  '-r',
  '-s',
  '--resume',
  '--session',
  '--session-id',
  '--input-format',
  '--output-format',
  '--allowed-tools',
  '--allowedTools',
  '--disallowed-tools',
  '--disallowedTools',
  '--max-turns',
  '--max-budget-usd',
  '--permission-mode',
  '--background-timeout',
  // From here on: hidden, as above.
  '--permission-prompt-tool',
  '--fallback-model',
  '--setting-sources',
  '--betas',
  '--max-thinking-tokens',
  '--effort',
  '--thinking',
  '--thinking-display'
])

export function isMakiNonInteractiveCommand(tokens: readonly string[]): boolean {
  let expectsSubcommand = true
  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index]!
    if (token === '--') {
      return false
    }
    if (EXIT_OPTIONS.has(token)) {
      return true
    }
    if (token.startsWith('-')) {
      index += VALUE_OPTIONS.has(token) ? 1 : 0
      // Why: `ps` drops quotes, so in `--add-dir /tmp/AI models` the second word may belong to the value, not name a subcommand.
      expectsSubcommand &&=
        !SPACED_VALUE_OPTIONS.has(optionName(token)) || /\s/.test(tokens[index] ?? '')
      continue
    }
    if (expectsSubcommand && SUBCOMMANDS.has(token)) {
      return true
    }
    expectsSubcommand = false
  }
  return false
}
