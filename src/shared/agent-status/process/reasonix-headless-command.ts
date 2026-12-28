import { isPrintModeHeadlessOneShotCommand } from './print-mode-headless-command'

// Reasonix runs headless via `-p`/`--print` or the `run` subcommand; neither hosts the interactive TUI.
export function isReasonixHeadlessOneShotCommand(tokens: readonly string[]): boolean {
  if (tokens.slice(1).some((token) => token === 'run')) {
    return true
  }
  return isPrintModeHeadlessOneShotCommand(tokens)
}
