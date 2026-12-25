import { agentArgOptionTokens } from '../../agent-session/options/launch/agent-session-option-agent-args'
import { optionName } from './print-mode-headless-command'

const PRINT_FLAGS = new Set(['-p', '--print'])

// OpenClaude decides by the print flag alone: `--output-format json` without it still opens the TUI.
export function isOpenClaudeHeadlessCommand(tokens: readonly string[]): boolean {
  return agentArgOptionTokens(tokens)
    .slice(1)
    .some((token) => PRINT_FLAGS.has(optionName(token)))
}
