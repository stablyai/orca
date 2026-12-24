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

export function isMakiNonInteractiveCommand(tokens: readonly string[]): boolean {
  let sawPrompt = false
  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index]!
    if (token === '--') {
      return false
    }
    if (EXIT_OPTIONS.has(token)) {
      return true
    }
    if (token.startsWith('-')) {
      index += VALUE_OPTIONS.has(optionName(token)) && !token.includes('=') ? 1 : 0
      continue
    }
    // Why: `ps` drops quotes, so later words such as `usage` or `index` are usually prompt text.
    if (!sawPrompt && SUBCOMMANDS.has(token)) {
      return true
    }
    sawPrompt = true
  }
  return false
}
