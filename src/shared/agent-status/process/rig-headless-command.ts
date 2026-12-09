import { optionName } from './print-mode-headless-command'

// rig 0.47 grammar: `-p`/`--print` and `--json` run without the TUI, and a leading word is a launcher or plugin command (build, plugin, acp…).
const HEADLESS_FLAGS = new Set(['-p', '--print', '--json', '--help', '-h', '--version'])
const VALUE_FLAGS = new Set(['-r', '--resume', '-m', '--model'])

export function isRigHeadlessOneShotCommand(tokens: readonly string[]): boolean {
  let commandPosition = true
  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token === '--') {
      return false
    }
    if (HEADLESS_FLAGS.has(optionName(token))) {
      return true
    }
    if (!token.startsWith('-')) {
      if (commandPosition) {
        return true
      }
      continue
    }
    if (VALUE_FLAGS.has(token)) {
      index += 1
      continue
    }
    // Why: a plugin's `--<option> <value>` may take the next word, so that word no longer proves a command.
    if (token !== '--safe' && !token.includes('=')) {
      commandPosition = false
    }
  }
  return false
}
