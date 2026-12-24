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
const VALUE_OPTIONS = new Set([
  '-m',
  '--model',
  '-r',
  '-s',
  '--resume',
  '--session',
  '--session-id',
  '--image',
  '--input-format',
  '--output-format',
  '--allowed-tools',
  '--allowedTools',
  '--disallowed-tools',
  '--disallowedTools',
  '--system-prompt',
  '--append-system-prompt',
  '--max-turns',
  '--max-budget-usd',
  '--permission-mode',
  '--background-timeout',
  // Hidden in `maki --help`; accepted for Claude Code compatibility.
  '--permission-prompt-tool',
  '--fallback-model',
  '--settings',
  '--setting-sources',
  '--add-dir',
  '--mcp-config',
  '--tools',
  '--betas',
  '--max-thinking-tokens',
  '--effort',
  '--json-schema',
  '--thinking',
  '--thinking-display'
])
const FREE_TEXT_OPTIONS = new Set(['--system-prompt', '--append-system-prompt'])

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
      // Why: `ps` drops quotes, so words after a one-word value may be the rest of that prose, not a subcommand.
      expectsSubcommand &&=
        !FREE_TEXT_OPTIONS.has(optionName(token)) || /\s/.test(tokens[index] ?? '')
      continue
    }
    if (expectsSubcommand && SUBCOMMANDS.has(token)) {
      return true
    }
    expectsSubcommand = false
  }
  return false
}
