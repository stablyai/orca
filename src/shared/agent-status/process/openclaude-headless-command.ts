import { optionName } from './print-mode-headless-command'

const PRINT_FLAGS = new Set(['-p', '--print'])

// OpenClaude decides by the print flag alone: `--output-format json` without it still opens the TUI.
export function isOpenClaudeHeadlessCommand(tokens: readonly string[]): boolean {
  for (let index = 1; index < tokens.length; index += 1) {
    const name = optionName(tokens[index])
    if (PRINT_FLAGS.has(name)) {
      return true
    }
    const isPromptWord = !name.startsWith('-') && !tokens[index - 1].startsWith('-')
    // ps drops quotes, so a `-p` after prompt text may belong to the prompt.
    if (name === '--' || name === '--prefill' || isPromptWord) {
      return false
    }
  }
  return false
}
