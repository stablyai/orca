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
  '--allowed-tools',
  '--allowedTools',
  '--disallowed-tools',
  '--disallowedTools',
  '--system-prompt',
  '--append-system-prompt',
  '--background-timeout',
  '--input-format',
  '--output-format'
])

const FREE_TEXT_OPTIONS = new Set(['--system-prompt', '--append-system-prompt'])

export function isMakiNonInteractiveCommand(tokens: readonly string[]): boolean {
  const separator = tokens.indexOf('--')
  const end = separator === -1 ? tokens.length : separator
  // Why: `ps` drops quotes, so words ahead of `--` or after free text may be prose such as `usage`, not a subcommand.
  let expectsSubcommand = separator === -1
  for (let index = 1; index < end; index += 1) {
    const token = tokens[index]!
    if (EXIT_OPTIONS.has(token)) {
      return true
    }
    if (token.startsWith('-')) {
      expectsSubcommand &&= !FREE_TEXT_OPTIONS.has(optionName(token))
      index += VALUE_OPTIONS.has(token) ? 1 : 0
      continue
    }
    if (expectsSubcommand && SUBCOMMANDS.has(token)) {
      return true
    }
    expectsSubcommand = false
  }
  return false
}
