import {
  findInterpreterEntrypointToken,
  isInterpreterProcessName
} from './agent-command-line-entrypoint'

// mcode 0.8.3 grammar. `init` and bare `provider`/`plugin`/`mcp` open the TUI; their child commands do not.
const ONE_SHOT_SUBCOMMANDS = new Set([
  'exec',
  'acp',
  'app-server',
  'app',
  'ppt',
  'login',
  'logout',
  'update',
  'help'
])
const TUI_OR_CHILD_SUBCOMMANDS = new Set(['provider', 'plugin', 'mcp'])
/** Whole prompts mcode dispatches as subcommands even after `--`. */
export const MINIMAX_CODE_SUBCOMMANDS: readonly string[] = [
  ...ONE_SHOT_SUBCOMMANDS,
  ...TUI_OR_CHILD_SUBCOMMANDS,
  'init'
]
const VALUE_OPTIONS = new Set([
  '-m',
  '--model',
  '--advisor',
  '--tui-mode',
  '--mode',
  '--system-prompt',
  '--system-prompt-file',
  '--append-system-prompt',
  '--append-system-prompt-file'
])
const EXIT_OPTIONS = new Set(['-h', '--help', '-V', '--version'])

function basename(token: string): string {
  return (token.replace(/\\/g, '/').split('/').pop() ?? token).toLowerCase()
}

function isOneShotOperand(tokens: readonly string[], index: number): boolean {
  const operand = tokens[index] ?? ''
  if (ONE_SHOT_SUBCOMMANDS.has(operand)) {
    return true
  }
  return TUI_OR_CHILD_SUBCOMMANDS.has(operand) && index + 1 < tokens.length
}

export function isMiniMaxCodeNonInteractiveCommand(tokens: readonly string[]): boolean {
  const command = basename(tokens[0] ?? '').replace(/\.(?:exe|cmd|bat|ps1)$/i, '')
  let entrypointIndex = 0
  if (isInterpreterProcessName(command)) {
    const entrypoint = findInterpreterEntrypointToken([...tokens], command)
    if (!entrypoint) {
      return false
    }
    entrypointIndex = tokens.indexOf(entrypoint, 1)
  }
  let sawPrompt = false
  for (let index = entrypointIndex + 1; index < tokens.length; index += 1) {
    const token = tokens[index] ?? ''
    // Why: mcode still dispatches a subcommand named right after `--` (`mcode -- logout` logs out).
    if (token === '--') {
      return !sawPrompt && isOneShotOperand(tokens, index + 1)
    }
    if (EXIT_OPTIONS.has(token)) {
      return true
    }
    if (VALUE_OPTIONS.has(token)) {
      index += 1
      continue
    }
    if (token === '--session') {
      // `--session [id]` takes the next token only when it is not an option.
      if (tokens[index + 1] !== undefined && !tokens[index + 1].startsWith('-')) {
        index += 1
      }
      continue
    }
    if (token.startsWith('-') || sawPrompt) {
      continue
    }
    if (isOneShotOperand(tokens, index)) {
      return true
    }
    // Why: options after the prompt still parse (`mcode "fix bug" --help` prints help and exits).
    sawPrompt = true
  }
  return false
}
