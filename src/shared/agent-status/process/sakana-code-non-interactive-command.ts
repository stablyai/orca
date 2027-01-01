import { optionName } from './print-mode-headless-command'

const VALUE_OPTIONS = new Set([
  '--model',
  '--effort',
  '--engine',
  '-C',
  '--cwd',
  '--cd',
  '--permission-mode',
  '-o',
  '--output-last-message'
])
const EXIT_OPTIONS = new Set(['-h', '--help', '-V', '--version', '--prompt'])

// sakana 0.2.1 grammar: only the bare command and `resume` host the TUI.
export function isSakanaCodeNonInteractiveCommand(tokens: readonly string[]): boolean {
  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (EXIT_OPTIONS.has(optionName(token)) || token.startsWith('-p')) {
      return true
    }
    if (VALUE_OPTIONS.has(token)) {
      index += 1
    } else if (!token.startsWith('-')) {
      return token !== 'resume'
    }
  }
  return false
}
