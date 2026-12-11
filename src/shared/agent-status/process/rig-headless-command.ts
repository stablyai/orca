import { optionName } from './print-mode-headless-command'

// rig 0.47 grammar (rig-harness-protocol read_args): `-p`/`--print` and `--json` run without the TUI, and the first
// word, also the first after `--`, is a launcher or plugin command (build, plugin, acp…).
const HEADLESS_FLAGS = new Set(['-p', '--print', '--json', '--help', '-h', '--version'])
// Options that take the next word as their value; `--tools`/`--answer` are default plugin options (`rig help`).
const VALUE_FLAGS = new Set(['-r', '--resume', '-m', '--model', '--tools', '--answer'])
const NO_VALUE_FLAGS = new Set(['--safe', '--traffic-log'])

export function isRigHeadlessOneShotCommand(tokens: readonly string[]): boolean {
  let commandPosition = true
  for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index]
    if (token === '--') {
      return index + 1 < tokens.length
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
    // Why: an unknown plugin's `--<option> <value>` may take the next word, so that word no longer proves a command.
    if (!NO_VALUE_FLAGS.has(token) && !token.includes('=')) {
      commandPosition = false
    }
  }
  return false
}
