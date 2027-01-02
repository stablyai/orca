import { optionName } from './print-mode-headless-command'

// `gjc -p`, `--mode json`, and `gjc acp` never host the interactive TUI.
export function isGajaeCodeHeadlessOneShotCommand(tokens: readonly string[]): boolean {
  if (
    tokens[1] === 'acp' ||
    tokens[1] === 'sdk' ||
    tokens[1] === 'update' ||
    tokens[1] === 'models'
  ) {
    return true
  }
  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index] ?? ''
    if (token === '--') {
      return false
    }
    // Flattened process capture loses argv boundaries: only the `launch` subcommand may carry
    // options after a positional token; other positionals are prompt text, not CLI flags.
    if (!token.startsWith('-')) {
      if (index === 1 && token === 'launch') {
        continue
      }
      return false
    }
    const name = optionName(token)
    if (name === '--print' || name === '-p' || name === '--list-models' || name === '--version') {
      return true
    }
    if (name === '--mode') {
      const value = token.includes('=') ? token.slice(token.indexOf('=') + 1) : tokens[index + 1]
      if (value === 'json' || value === 'acp') {
        return true
      }
    }
  }
  return false
}
