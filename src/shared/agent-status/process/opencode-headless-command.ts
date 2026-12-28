import { envProgramIndex } from '../../shell/command-resolution/env-program-index'
import { getCommandTokenPathBasename } from '../../shell/command-resolution/command-token-scanner'
import type { AgentStartupShell } from '../../agent-launch/startup/tui-agent-startup-shell'
import { startupProgramTokenIndex } from '../../agent-launch/startup/powershell-call-operator'

const RUN_VALUE_FLAGS = new Set([
  '--log-level',
  '--completions',
  '--server',
  '--session',
  '-s',
  '--model',
  '-m',
  '--agent',
  '--format',
  '--file',
  '-f',
  '--title'
])

export function findOpenCodeRunCommand(
  tokens: readonly string[],
  shell: AgentStartupShell = 'posix'
): { runIndex: number; messageSeparatorIndex: number | null } | null {
  const commandPosition =
    shell === 'posix' ? envProgramIndex(tokens) : startupProgramTokenIndex(tokens, shell)
  if (commandPosition > 0) {
    const binary = getCommandTokenPathBasename(tokens[commandPosition] ?? '')
      .toLowerCase()
      .replace(/\.(?:exe|cmd)$/, '')
    if (binary !== 'opencode' && binary !== 'opencode2') {
      return null
    }
  }
  for (let index = commandPosition + 1; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (!token.startsWith('-')) {
      if (token !== 'run') {
        return null
      }
      for (let argumentIndex = index + 1; argumentIndex < tokens.length; argumentIndex += 1) {
        const argument = tokens[argumentIndex]
        if (argument === '--') {
          return { runIndex: index, messageSeparatorIndex: argumentIndex }
        }
        if (RUN_VALUE_FLAGS.has(argument)) {
          argumentIndex += 1
        }
      }
      return { runIndex: index, messageSeparatorIndex: null }
    }
    // A TUI prompt or model named "run" is data, not a subcommand.
    if (token === '--') {
      return null
    }
    if (token === '--prompt' || RUN_VALUE_FLAGS.has(token)) {
      index += 1
    }
  }
  return null
}

// OpenCode run's process lifetime is its turn; v1 still reports through its plugin.
export function isOpenCodeRunCommand(
  tokens: readonly string[],
  shell: AgentStartupShell = 'posix'
): boolean {
  return findOpenCodeRunCommand(tokens, shell) !== null
}
